
/************************************************************
 * ROUTE ANALYTICS DASHBOARD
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

const BIGQUERY_PROJECT_ID = 'veep-production';

const ROUTE_CACHE_FILE_ID =
  '1FDWumaP9kV5eQR7IGjMEy7Sp436I81C4';

const ROUTE_DASHBOARD_HTML = 'RouteDashboard';


/* =========================================================
   2. BIGQUERY SQL
========================================================= */

const ROUTE_QUERY = [

  "DECLARE start_date DATE;",
  "DECLARE end_date DATE;",
  "DECLARE flight_status_complete ARRAY<STRING>;",

  "SET start_date = DATE_SUB(CURRENT_DATE(), INTERVAL 6 MONTH);",
  "SET end_date = CURRENT_DATE();",
  "SET flight_status_complete = ['S', 'OC'];",

  "WITH",

  "-- =====================================================",
  "-- FLIGHT",
  "-- =====================================================",

  "raw_flight AS (",
  "  SELECT",
  "    partition_date,",
  "    'Flight' AS service,",
  "    departure_airport_code AS departure,",
  "    arrival_airport_code AS arrival,",
  "    CONCAT(departure_airport_code, ' -> ', arrival_airport_code) AS route,",
  "    CAST(first_departure_date AS DATE) AS departure_date,",
  "    customer_id AS user_id,",
  "    IFNULL(number_adult, 0) + IFNULL(number_child, 0) AS total_seat,",
  "    order_id AS success_order_id,",
  "    IFNULL(gmv_incl_vat, 0) - IFNULL(total_vat, 0) AS gmv_excl_vat,",
  "    SAFE_CAST(window_booking AS INT64) AS window_booking",
  "  FROM `veep-production.ce_data.tb_flight_order_detail_view`",
  "  WHERE partition_date BETWEEN start_date AND end_date",
  "    AND flight_status IN UNNEST(flight_status_complete)",
  "    AND IFNULL(is_refund, 0) != 1",
  "    AND trip_type = 'D'",
  "),",

  "-- =====================================================",
  "-- BUS",
  "-- =====================================================",

  "raw_bus AS (",
  "  SELECT",
  "    partition_date,",
  "    'Bus' AS service,",
  "    from_province_name AS departure,",
  "    to_province_name AS arrival,",
  "    CONCAT(from_province_name, ' -> ', to_province_name) AS route,",
  "    CAST(departure_time AS DATE) AS departure_date,",
  "    customer_id AS user_id,",
  "    IFNULL(seat_numbs, 0) AS total_seat,",
  "    order_id AS success_order_id,",
  "    IFNULL(gmv, 0) - IFNULL(commission, 0) + IFNULL(commission_excl_vat, 0) AS gmv_excl_vat,",
  "    DATE_DIFF(CAST(departure_time AS DATE), partition_date, DAY) AS window_booking",
  "  FROM `veep-production.ce_data.tb_bus_order`",
  "  WHERE partition_date BETWEEN start_date AND end_date",
  "    AND status = 'order_success'",
  "),",

  "-- =====================================================",
  "-- TRAIN",
  "-- =====================================================",

  "raw_train AS (",
  "  SELECT",
  "    partition_date,",
  "    'Train' AS service,",
  "    departure_city AS departure,",
  "    arrival_city AS arrival,",
  "    CONCAT(departure_city, ' -> ', arrival_city) AS route,",
  "    CAST(first_departure_date AS DATE) AS departure_date,",
  "    buyer_id AS user_id,",
  "    IFNULL(nb_seat, 0) AS total_seat,",
  "    order_id AS success_order_id,",
  "    IFNULL(gmv_incl_vat, 0) - IFNULL(total_be_vat, 0) AS gmv_excl_vat,",
  "    DATE_DIFF(CAST(first_departure_date AS DATE), partition_date, DAY) AS window_booking",
  "  FROM `veep-production.ce_data.bi_tb_train_order_detail`",
  "  WHERE partition_date BETWEEN start_date AND end_date",
  "    AND status = 'S'",
  "),",

  "-- =====================================================",
  "-- UNION ALL SERVICES",
  "-- =====================================================",

  "union_all_service AS (",
  "  SELECT * FROM raw_flight",
  "  UNION ALL",
  "  SELECT * FROM raw_bus",
  "  UNION ALL",
  "  SELECT * FROM raw_train",
  "),",

  "with_window_booking AS (",
  "  SELECT * FROM union_all_service",
  ")",

  // =====================================================
  // FINAL OUTPUT
  // =====================================================

  "SELECT",
  "  partition_date,",
  "  service,",
  "  departure,",
  "  arrival,",
  "  route,",
  "  departure_date,",
  "  window_booking,",

  "  CASE",
  "    WHEN window_booking IS NULL THEN 'Unknown'",
  "    WHEN window_booking <= 1 THEN 'a. 0-1 ngày'",
  "    WHEN window_booking <= 3 THEN 'b. 1-3 ngày'",
  "    WHEN window_booking <= 7 THEN 'c. 3-7 ngày'",
  "    WHEN window_booking <= 14 THEN 'd. 7-14 ngày'",
  "    WHEN window_booking <= 30 THEN 'e. 14-30 ngày'",
  "    WHEN window_booking <= 60 THEN 'f. 30-60 ngày'",
  "    ELSE 'g. Trên 60 ngày'",
  "  END AS window_booking_group,",

  "  SUM(total_seat) AS total_seat,",
  "  COUNT(DISTINCT success_order_id) AS total_orders,",
  "  ROUND(SUM(gmv_excl_vat)) AS total_gmv",

  "FROM with_window_booking",

  "GROUP BY",
  "  partition_date,",
  "  service,",
  "  departure,",
  "  arrival,",
  "  route,",
  "  departure_date,",
  "  window_booking,",
  "  window_booking_group",

  "HAVING COUNT(DISTINCT success_order_id) > 0",

  "ORDER BY",
  "  partition_date DESC,",
  "  service,",
  "  route,",
  "  departure_date"

].join('\n');


/* =========================================================
   3. WEB APP ENTRY POINT
========================================================= */

/**
 * Web App entry point.
 * Only serves HTML.
 * Does NOT execute BigQuery.
 */
function doGet() {

  return HtmlService
    .createHtmlOutputFromFile(ROUTE_DASHBOARD_HTML)
    .setTitle('Route Analytics Dashboard')
    .setXFrameOptionsMode(
      HtmlService.XFrameOptionsMode.ALLOWALL
    );

}


/**
 * Optional: Open dashboard as a modal
 * from Google Sheets.
 */
function showRouteDashboard() {

  const html = HtmlService
    .createHtmlOutputFromFile(ROUTE_DASHBOARD_HTML)
    .setWidth(1700)
    .setHeight(950);

  SpreadsheetApp
    .getUi()
    .showModalDialog(html, 'Route Analytics Dashboard');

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
function loadRouteDashboardData() {

  // Step 1: Try existing cache
  const cachedPayload = readRouteCache_();

  if (cachedPayload !== null) {

    Logger.log(
      'Route Dashboard: Using existing cache. Rows = ' +
      cachedPayload.count
    );

    return cachedPayload;

  }

  // Step 2: Cache does not exist.
  // Query BigQuery and create cache.
  Logger.log(
    'Route Dashboard: Cache not found. Running BigQuery query.'
  );

  refreshRouteDashboardCache_(true);

  // Step 3: Return newly created cache
  const newPayload = readRouteCache_();

  if (newPayload === null) {
    throw new Error(
      'Unable to read Route Dashboard cache after BigQuery query.'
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
function refreshRouteDashboardCache() {

  return refreshRouteDashboardCache_(false);

}


/**
 * Internal cache refresh function.
 *
 * onlyIfMissing:
 * - true: only query if cache is still missing after lock acquired.
 * - false: always query BigQuery.
 */
function refreshRouteDashboardCache_(onlyIfMissing) {

  const lock = LockService.getScriptLock();

  try {

    // Wait for another request to finish if necessary.
    lock.waitLock(30000);

    // Another user may already have created the cache
    // while this request was waiting.
    if (onlyIfMissing) {

      const existingPayload = readRouteCache_();

      if (existingPayload !== null) {

        Logger.log(
          'Route Dashboard: Cache was created by another request.'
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
    Logger.log('Route Dashboard: Executing BigQuery.');

    const rows = executeRouteQuery_();

    // Build cache payload
    const payload = {
      generatedAt: new Date().toISOString(),
      count: rows.length,
      rows: rows
    };

    // Write JSON cache to Google Drive
    writeRouteCache_(payload);

    Logger.log(
      'Route Dashboard: Cache updated. Rows = ' + rows.length
    );

    return {
      success: true,
      cached: false,
      generatedAt: payload.generatedAt,
      count: payload.count
    };

  } catch (error) {

    Logger.log(
      'Route Dashboard refresh error: ' +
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
function getRouteCacheFile_() {

  const file = DriveApp.getFileById(
    ROUTE_CACHE_FILE_ID
  );

  if (file.isTrashed()) {

    throw new Error(
      'Route cache file is in trash. Please restore it.'
    );

  }

  return file;

}


/**
 * Read JSON cache.
 *
 * Return:
 * - Valid payload if cache exists.
 * - null if cache is missing or invalid.
 */
function readRouteCache_() {

  try {

    const file = getRouteCacheFile_();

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
      'Route cache read error: ' +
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
function writeRouteCache_(payload) {

  const file = getRouteCacheFile_();

  const json = JSON.stringify(payload);

  file.setContent(json);

}


/**
 * Public function for reading cache only.
 * Does NOT execute BigQuery.
 */
function getRouteSheetData() {

  const payload = readRouteCache_();

  if (payload === null) {

    return {
      generatedAt: null,
      count: 0,
      rows: []
    };

  }

  return payload;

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
function executeRouteQuery_() {

  const request = {
    query: ROUTE_QUERY,
    useLegacySql: false,
    timeoutMs: 10000,
    maxResults: 10000
  };

  // -------------------------------------------------------
  // STEP 1: START BIGQUERY JOB
  // -------------------------------------------------------

  let queryResults = BigQuery.Jobs.query(
    request,
    BIGQUERY_PROJECT_ID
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
      BIGQUERY_PROJECT_ID,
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
      BIGQUERY_PROJECT_ID,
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

  appendBigQueryRows_(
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
      BIGQUERY_PROJECT_ID,
      jobId,
      nextPageOptions
    );

    if (!schema && nextPage.schema) {
      schema = nextPage.schema;
    }

    appendBigQueryRows_(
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
function appendBigQueryRows_(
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

      record[field.name] = convertBigQueryValue_(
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
function convertBigQueryValue_(value, type) {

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
function testReadRouteCache() {

  const payload = getRouteSheetData();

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
function manualRefreshRouteDashboard() {

  const result = refreshRouteDashboardCache();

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
function testLoadRouteDashboardData() {

  const payload = loadRouteDashboardData();

  Logger.log(
    'Generated at: ' + payload.generatedAt
  );

  Logger.log(
    'Rows: ' + payload.count
  );

}
