/************************************************************
 * PARTNER ANALYTICS DASHBOARD
 *
 * DATA FLOW
 * 1. Open Web App:
 *    - Read existing JSON cache.
 *    - If cache exists: return cached data.
 *    - If cache does not exist: query BigQuery and create cache.
 *
 * 2. Click Refresh Data:
 *    - Always query BigQuery.
 *    - Overwrite JSON cache.
 *    - Return fresh data to frontend.
 *
 * 3. Filters:
 *    - Handled entirely by frontend.
 *    - No BigQuery query.
 *
 * CACHE:
 *    - No automatic expiration.
 *    - Updated only when Refresh Data is clicked,
 *      or when cache is first created.
 ************************************************************/


/* =========================================================
   1. CONFIGURATION
========================================================= */

const PARTNER_BIGQUERY_PROJECT_ID = 'veep-production';

const PARTNER_DASHBOARD_HTML = 'PartnerDashboard';


/* =========================================================
   2. BIGQUERY SQL
========================================================= */

const PARTNER_QUERY = `DECLARE start_date DATE;
DECLARE end_date DATE;
SET start_date = DATE_SUB(CURRENT_DATE() - 1, INTERVAL 6 MONTH);
SET end_date = CURRENT_DATE() - 1;
WITH
raw_flight AS (
  SELECT partition_date, 'Flight' AS service,
    COALESCE(airline_name, 'Unknown') AS partner,
    departure_airport_code AS departure,
    arrival_airport_code AS arrival,
    CONCAT(departure_airport_code, ' -> ', arrival_airport_code) AS route,
    IFNULL(number_adult, 0) + IFNULL(number_child, 0) AS total_seat,
    order_id AS success_order_id,
    IFNULL(gmv_incl_vat, 0) - IFNULL(total_vat, 0) AS gmv_excl_vat
  FROM \`veep-production.ce_data.tb_flight_order_detail_view\`
  WHERE partition_date BETWEEN start_date AND end_date
    AND flight_status IN ('S', 'OC')
    AND IFNULL(is_refund, 0) != 1
    AND trip_type = 'D'
),
raw_bus AS (
  SELECT partition_date, 'Bus' AS service,
    COALESCE(company_name, 'Unknown') AS partner,
    from_province_name AS departure,
    to_province_name AS arrival,
    CONCAT(from_province_name, ' -> ', to_province_name) AS route,
    IFNULL(seat_numbs, 0) AS total_seat,
    order_id AS success_order_id,
    IFNULL(gmv, 0) - IFNULL(commission, 0) + IFNULL(commission_excl_vat, 0) AS gmv_excl_vat
  FROM \`veep-production.ce_data.tb_bus_order\`
  WHERE partition_date BETWEEN start_date AND end_date
    AND status = 'order_success'
),
union_all_service AS (
  SELECT * FROM raw_flight
  UNION ALL SELECT * FROM raw_bus
)
SELECT partition_date, service, partner, departure, arrival, route,
  SUM(total_seat) AS total_seat,
  COUNT(DISTINCT success_order_id) AS total_orders,
  ROUND(SUM(gmv_excl_vat)) AS total_gmv
FROM union_all_service
GROUP BY partition_date, service, partner, departure, arrival, route
HAVING COUNT(DISTINCT success_order_id) > 0
ORDER BY partition_date DESC, service, partner, route`;


/* =========================================================
   3. WEB APP ENTRY POINT
========================================================= */

/**
 * Optional: Open dashboard as a modal
 * from Google Sheets.
 */
function showPartnerDashboard() {

  const html = HtmlService
    .createHtmlOutputFromFile(PARTNER_DASHBOARD_HTML)
    .setWidth(1700)
    .setHeight(950);

  SpreadsheetApp
    .getUi()
    .showModalDialog(html, 'Partner Analytics Dashboard');

}


/* =========================================================
   4. MAIN DATA LOADING
========================================================= */

/**
 * Called by frontend when Web App opens.
 *
 * Behavior:
 * - Cache exists: return cache immediately.
 * - Cache missing/invalid: query BigQuery and create cache.
 *
 * No automatic cache expiration.
 */
function loadPartnerDashboardData() {

  // Step 1: Try existing cache
  const cachedPayload = readPartnerCache_();

  if (cachedPayload !== null) {

    Logger.log(
      'Partner Dashboard: Using existing cache. Rows = ' +
      cachedPayload.count
    );

    return cachedPayload;

  }

  // Step 2: Cache does not exist.
  // Query BigQuery and create cache.
  Logger.log(
    'Partner Dashboard: Cache not found. Running BigQuery query.'
  );

  refreshPartnerDashboardCache_(true);

  // Step 3: Return newly created cache
  const newPayload = readPartnerCache_();

  if (newPayload === null) {
    throw new Error(
      'Unable to read Partner Dashboard cache after BigQuery query.'
    );
  }

  return newPayload;

}


/**
 * Called by frontend when user clicks Refresh Data.
 *
 * Always executes a new BigQuery query.
 * Always overwrites existing cache.
 */
function refreshPartnerDashboardCache() {

  return refreshPartnerDashboardCache_(false);

}


/**
 * Internal cache refresh function.
 *
 * onlyIfMissing:
 * - true: only query if cache is still missing after lock acquired.
 * - false: always query BigQuery.
 */
function refreshPartnerDashboardCache_(onlyIfMissing) {

  const lock = LockService.getScriptLock();

  try {

    // Wait for another request to finish if necessary.
    lock.waitLock(30000);

    // Another user may already have created the cache
    // while this request was waiting.
    if (onlyIfMissing) {

      const existingPayload = readPartnerCache_();

      if (existingPayload !== null) {

        Logger.log(
          'Partner Dashboard: Cache was created by another request.'
        );

        return {
          success: true,
          cached: true,
          generatedAt: existingPayload.generatedAt,
          count: existingPayload.count
        };

      }

    }

    // Execute BigQuery
    Logger.log('Partner Dashboard: Executing BigQuery.');

    const rows = executePartnerQuery_();

    // Build cache payload
    const payload = {
      generatedAt: new Date().toISOString(),
      count: rows.length,
      rows: rows
    };

    // Write JSON cache to Google Drive
    writePartnerCache_(payload);

    Logger.log(
      'Partner Dashboard: Cache updated. Rows = ' + rows.length
    );

    return {
      success: true,
      cached: false,
      generatedAt: payload.generatedAt,
      count: payload.count
    };

  } catch (error) {

    Logger.log(
      'Partner Dashboard refresh error: ' +
      (error.stack || error.message || error)
    );

    throw error;

  } finally {

    if (lock.hasLock()) {
      lock.releaseLock();
    }

  }

}

/* =========================================================
   5. CACHE FUNCTIONS
========================================================= */

/**
 * Get cache file from Google Drive.
 */
function getPartnerCacheFile_() {

  // Create a dedicated Drive JSON cache and remember its ID in Script Properties.
  const properties = PropertiesService.getScriptProperties();
  let fileId = properties.getProperty('PARTNER_CACHE_FILE_ID');

  if (fileId) {
    try {
      const existingFile = DriveApp.getFileById(fileId);
      if (!existingFile.isTrashed()) {
        return existingFile;
      }
    } catch (error) {
      Logger.log('Partner cache file unavailable. Creating a new one: ' + error.message);
    }
  }

  const newFile = DriveApp.createFile(
    'PartnerDashboardCache.json',
    JSON.stringify({ generatedAt: null, rows: [] }),
    MimeType.PLAIN_TEXT
  );

  properties.setProperty('PARTNER_CACHE_FILE_ID', newFile.getId());
  return newFile;

}


/**
 * Read JSON cache.
 *
 * Return:
 * - Valid payload if cache exists.
 * - null if cache is missing or invalid.
 */
function readPartnerCache_() {

  try {

    const file = getPartnerCacheFile_();

    const content = file.getBlob().getDataAsString();

    if (!content || !content.trim()) {
      return null;
    }

    const payload = JSON.parse(content);

    if (
      !payload ||
      !Array.isArray(payload.rows) ||
      !payload.generatedAt
    ) {
      return null;
    }

    return {
      generatedAt: payload.generatedAt,
      count: payload.rows.length,
      rows: payload.rows
    };

  } catch (error) {

    Logger.log(
      'Partner cache read error: ' +
      (error.message || error)
    );

    return null;

  }

}


/**
 * Write JSON cache.
 *
 * Overwrites existing cache file.
 */
function writePartnerCache_(payload) {

  const file = getPartnerCacheFile_();

  const json = JSON.stringify(payload);

  file.setContent(json);

}


/**
 * Public function for reading cache only.
 * Does NOT execute BigQuery.
 */
function getPartnerSheetData() {
  return loadPartnerDashboardData();
}


/* =========================================================
   6. BIGQUERY EXECUTION
========================================================= */

/**
 * Execute BigQuery query and retrieve all result pages.
 *
 * Requires:
 * Apps Script > Services > BigQuery API
 *
 * Important:
 * - Get the actual job location from BigQuery.
 * - Pass location to every getQueryResults request.
 * - Retrieve all result pages.
 */
function executePartnerQuery_() {

  const request = {
    query: PARTNER_QUERY,
    useLegacySql: false,
    timeoutMs: 10000,
    maxResults: 10000
  };

  // -------------------------------------------------------
  // STEP 1: START BIGQUERY JOB
  // -------------------------------------------------------

  let queryResults = BigQuery.Jobs.query(
    request,
    PARTNER_BIGQUERY_PROJECT_ID
  );

  if (!queryResults.jobReference) {

    throw new Error(
      'BigQuery did not return a job reference.'
    );

  }

  const jobId = queryResults.jobReference.jobId;

  let jobLocation = queryResults.jobReference.location || null;

  Logger.log('BigQuery Job ID: ' + jobId);
  Logger.log('Initial Job Location: ' + jobLocation);

  // -------------------------------------------------------
  // STEP 2: GET JOB LOCATION IF NOT RETURNED
  // -------------------------------------------------------

  if (!jobLocation) {

    const jobInfo = BigQuery.Jobs.get(
      PARTNER_BIGQUERY_PROJECT_ID,
      jobId
    );

    if (jobInfo.jobReference) {
      jobLocation = jobInfo.jobReference.location || null;
    }

    Logger.log('Resolved Job Location: ' + jobLocation);

  }

  // -------------------------------------------------------
  // STEP 3: BUILD QUERY OPTIONS
  // -------------------------------------------------------

  const queryOptions = {
    timeoutMs: 10000,
    maxResults: 10000
  };

  if (jobLocation) {
    queryOptions.location = jobLocation;
  }

  // -------------------------------------------------------
  // STEP 4: WAIT UNTIL QUERY COMPLETES
  // -------------------------------------------------------

  let retryCount = 0;
  const maxRetries = 300;

  while (!queryResults.jobComplete) {

    if (retryCount >= maxRetries) {
      throw new Error(
        'BigQuery query timeout: Job did not complete after 5 minutes. Job ID: ' +
        jobId
      );
    }

    Utilities.sleep(1000);

    retryCount++;

    queryResults = BigQuery.Jobs.getQueryResults(
      PARTNER_BIGQUERY_PROJECT_ID,
      jobId,
      queryOptions
    );

  }

  // -------------------------------------------------------
  // STEP 5: CHECK BIGQUERY ERRORS
  // -------------------------------------------------------

  if (
    queryResults.errors &&
    queryResults.errors.length > 0
  ) {

    throw new Error(
      'BigQuery query error: ' +
      JSON.stringify(queryResults.errors)
    );

  }

  // -------------------------------------------------------
  // STEP 6: READ FIRST PAGE
  // -------------------------------------------------------

  const allRows = [];

  let schema = queryResults.schema;

  appendPartnerBigQueryRows_(
    allRows,
    queryResults.rows || [],
    schema
  );

  let pageToken = queryResults.pageToken;

  // -------------------------------------------------------
  // STEP 7: READ ALL REMAINING PAGES
  // -------------------------------------------------------

  while (pageToken) {

    const nextPageOptions = {
      pageToken: pageToken,
      maxResults: 10000,
      timeoutMs: 10000
    };

    if (jobLocation) {
      nextPageOptions.location = jobLocation;
    }

    const nextPage = BigQuery.Jobs.getQueryResults(
      PARTNER_BIGQUERY_PROJECT_ID,
      jobId,
      nextPageOptions
    );

    if (!schema && nextPage.schema) {
      schema = nextPage.schema;
    }

    appendPartnerBigQueryRows_(
      allRows,
      nextPage.rows || [],
      schema
    );

    pageToken = nextPage.pageToken;

  }

  // -------------------------------------------------------
  // STEP 8: RETURN ALL DATA
  // -------------------------------------------------------

  Logger.log('BigQuery Job ID: ' + jobId);
  Logger.log('BigQuery Job Location: ' + jobLocation);
  Logger.log(
    'BigQuery completed. Total rows = ' + allRows.length
  );

  return allRows;

}

/**
 * Convert BigQuery result rows to JavaScript objects.
 */
function appendPartnerBigQueryRows_(
  output,
  rows,
  schema
) {

  if (!rows || rows.length === 0) {
    return;
  }

  if (!schema || !schema.fields) {

    throw new Error(
      'BigQuery result schema is missing.'
    );

  }

  const fields = schema.fields;

  rows.forEach(function(row) {

    const record = {};

    row.f.forEach(function(cell, index) {

      const field = fields[index];

      record[field.name] = convertPartnerBigQueryValue_(
        cell.v,
        field.type
      );

    });

    output.push(record);

  });

}


/**
 * Convert BigQuery values into JavaScript values.
 */
function convertPartnerBigQueryValue_(value, type) {

  if (value === null || value === undefined) {
    return null;
  }

  switch (String(type).toUpperCase()) {

    case 'INTEGER':
    case 'INT64':
    case 'FLOAT':
    case 'FLOAT64':
    case 'NUMERIC':
    case 'BIGNUMERIC':

      return Number(value);

    case 'BOOLEAN':
    case 'BOOL':

      return value === true || value === 'true';

    case 'DATE':
    case 'DATETIME':
    case 'TIMESTAMP':
    case 'TIME':
    case 'STRING':

      return String(value);

    default:

      return value;

  }

}


/* =========================================================
   7. MANUAL TEST FUNCTIONS
========================================================= */

/**
 * Test: Read cache only.
 * Does NOT execute BigQuery.
 */
function testReadPartnerCache() {

  const payload = getPartnerSheetData();

  Logger.log(
    'Cache generated at: ' + payload.generatedAt
  );

  Logger.log(
    'Cache row count: ' + payload.count
  );

}


/**
 * Test: Force a new BigQuery query and update cache.
 */
function manualRefreshPartnerDashboard() {

  const result = refreshPartnerDashboardCache();

  Logger.log(
    'Manual refresh result: ' +
    JSON.stringify(result)
  );

}


/**
 * Test: Load dashboard data.
 *
 * If cache exists: read cache.
 * If cache does not exist: query BigQuery.
 */
function testLoadPartnerDashboardData() {

  const payload = loadPartnerDashboardData();

  Logger.log(
    'Generated at: ' + payload.generatedAt
  );

  Logger.log(
    'Rows: ' + payload.count
  );

}