/************************************************************
 * PROMOTION ANALYTICS DASHBOARD
 * - Runs the supplied BigQuery SQL directly.
 * - Stores results in a dedicated Drive JSON cache.
 * - Keeps the dashboard UI in a separate PromotionDashboard.html file.
 ************************************************************/

const PROMOTION_BIGQUERY_PROJECT_ID = 'veep-production';
const PROMOTION_CACHE_PROPERTY = 'PROMOTION_CACHE_FILE_ID';
const PROMOTION_CACHE_FILE_NAME = 'dashboard_cache_promotion.json';

const ROUTE_ANALYSIS_URL = 'https://script.google.com/a/macros/be.xyz/s/AKfycbx2kJSFTtAG_Cx7WmOQ7PawH4W2hyKmx1oVfrDzDvEzmwoW7jM2RGnn42vDkkzQ2tsyVA/exec';
const PARTNER_ANALYSIS_URL = 'https://script.google.com/a/macros/be.xyz/s/AKfycbzUUIddIxlKCd9AHuM2KC8E7k8s_YCjAJH3vvrasyGy5CUjXFmbed_fMOFr1JhntxC1tQ/exec';

// BigQuery SQL from the supplied Promotion query.
// One syntax-only fix was applied: removed the trailing comma before
// "FROM flight_pfm" in the raw_flight SELECT.
const PROMOTION_QUERY = "declare start_date date;\ndeclare end_date date;\ndeclare flight_status_complete array<string>;\n\nset start_date = date_sub(current_date() - 1, interval 6 month);\nset end_date = current_date() - 1;\nset flight_status_complete = ['S', 'OC'];\n\n-- === GET COUPON INFO (Flight, Bus, Train only)\nwith coupon_info as (\n  select distinct\n    cast(coupon_id as string) as coupon_id,\n    case\n      when coupon_type = '6' then 'Bus'\n      when coupon_type = '7' then 'Train'\n      when coupon_type = '9' then 'Flight'\n    end as service,\n    team_budget,\n    campaign_code,\n    note,\n    case\n      when length(campaign_code) = 0 and length(note) = 0 then null\n      when length(campaign_code) != 0 then trim(split(campaign_code, ' - ')[safe_offset(0)])\n      when length(note) != 0 then trim(split(note, ' - ')[safe_offset(0)])\n      else null\n    end as level1,\n    case\n      when length(campaign_code) = 0 and length(note) = 0 then null\n      when length(campaign_code) != 0 then trim(split(campaign_code, ' - ')[safe_offset(1)])\n      when length(note) != 0 then trim(split(note, ' - ')[safe_offset(1)])\n      else null\n    end as level2,\n    case\n      when length(campaign_code) = 0 and length(note) = 0 then null\n      when length(campaign_code) != 0 then trim(split(campaign_code, ' - ')[safe_offset(2)])\n      when length(note) != 0 then trim(split(note, ' - ')[safe_offset(2)])\n      else null\n    end as level3,\n    coupon_title,\n    stack_type\n  from `veep-production.bi_dim_fact.dim_coupon_promo_engine`\n  where coupon_type in ('6', '7', '9')\n),\n\n-- === GET RFT (for Flight & Train)\nrft as (\n  select distinct\n    partition_date as rft_date,\n    user_id,\n    service_type\n  from `veep-production.bi_dim_fact.dim_rft_all_service`\n  where service_group = 'Mobility'\n    and partition_date between start_date and end_date\n  group by all\n),\n\n-- === FLIGHT \nraw_flight as (\n  with flight_pfm as (\n    select\n      partition_date,\n      'Flight' as service,\n      rft_date,\n      order_id,\n      customer_id as user_id,\n      case\n        when flight_status in unnest(flight_status_complete) and is_refund != 1 then 1\n        else 0\n      end as is_success,\n      sum(case when flight_status in unnest(flight_status_complete) and is_refund != 1 then ifnull(gmv_incl_vat, 0) - ifnull(total_vat, 0) else 0 end) as gmv_excl_vat,\n      sum(case when flight_status in unnest(flight_status_complete) and is_refund != 1 then ifnull(issuance_fee, 0) + ifnull(vat_deduction, 0) else 0 end) as revenue,\n      sum(case when flight_status in unnest(flight_status_complete) and is_refund != 1 then ifnull(beone_spending, 0) else 0 end) as beone_spending,\n      window_booking\n    from `veep-production.ce_data.tb_flight_order_detail_view` t0\n    left join (select * from rft where service_type = 'Flight') rft\n      on t0.customer_id = rft.user_id\n     and t0.partition_date = rft.rft_date\n    where partition_date between start_date and end_date\n    group by all\n  ),\n\n  -- === Gộp promo theo order_id TRƯỚC khi join vào flight_pfm\n  -- (1 order có thể có nhiều dòng coupon stack -> gộp lại thành 1 dòng)\n  flight_promo_base as (\n    select\n      t1.order_id,\n      coalesce(coupon_info.coupon_title, t1.note, t1.marketing_code) as promo_title_item,\n      nullif(coalesce(coupon_info.level1, trim(split(coalesce(t1.note, t1.marketing_code), ' - ')[safe_offset(0)])), '') as level1_item,\n      nullif(coalesce(coupon_info.level2, trim(split(coalesce(t1.note, t1.marketing_code), ' - ')[safe_offset(1)]), trim(split(coalesce(t1.note, t1.marketing_code), ' - ')[safe_offset(0)])), '') as level2_item,\n      nullif(coalesce(coupon_info.level3, trim(array_to_string(array(select trim(el) from unnest(split(coalesce(t1.note, t1.marketing_code), ' - ')) as el with offset where offset >= 2 order by offset), ' - '))), '') as level3_item,\n      t1.be_share_amount,\n      t1.nb_promo_per_order\n    from `veep-production.bi_dim_fact.fact_mob_flight_applied_promo` t1\n    left join (select * from coupon_info where service = 'Flight') coupon_info\n      on cast(t1.coupon_id as string) = coupon_info.coupon_id\n  ),\n\n  flight_promo_per_order as (\n    select\n      order_id,\n      -- promo_title: gộp distinct title, SORT alphabet trước khi nối -> A + B luôn = B + A\n      array_to_string(array_agg(distinct promo_title_item order by promo_title_item), ' + ') as promo_title,\n      array_to_string(array_agg(distinct level1_item ignore nulls order by level1_item), ' + ') as level1,\n      array_to_string(array_agg(distinct level2_item ignore nulls order by level2_item), ' + ') as level2,\n      array_to_string(array_agg(distinct level3_item ignore nulls order by level3_item), ' + ') as level3,\n      -- be_discount: sum đúng theo từng coupon (đã chia đều beone_spending theo nb_promo_per_order từ trước)\n      sum(ifnull(be_share_amount, 0)) as be_share_amount_total,\n      sum(safe_divide(1, coalesce(nb_promo_per_order, 1))) as beone_divide_factor_sum -- dùng để nhân lại với beone_spending ở ngoài\n    from flight_promo_base\n    group by order_id\n  )\n\n  select\n    t0.partition_date,\n    t0.service,\n    t0.rft_date,\n    case when fpo.promo_title is null then 'No Promo'\n         when fpo.level1 is null or length(fpo.level1) = 0 then 'Others'\n         else fpo.level1\n    end as level1,\n    case when fpo.promo_title is null then 'No Promo'\n         when fpo.level2 is null or length(fpo.level2) = 0 then 'Others'\n         else fpo.level2\n    end as level2,\n    case when fpo.promo_title is null then 'No Promo'\n         when fpo.level3 is null or length(fpo.level3) = 0 then 'Others'\n         else fpo.level3\n    end as level3,\n    coalesce(fpo.promo_title, 'No Promo') as promo_title,\n    t0.user_id,\n    count(distinct case when is_success = 1 then t0.order_id end) as orders,\n    sum(coalesce(t0.gmv_excl_vat, 0)) as full_gmv_of_order,\n    sum(coalesce(t0.revenue, 0)) as full_revenue_of_order,\n    sum(case when is_success = 1 then ifnull(fpo.be_share_amount_total, 0) + coalesce(t0.beone_spending, 0) * ifnull(fpo.beone_divide_factor_sum, 0) else 0 end) as be_discount,\n    t0.gmv_excl_vat,\n    t0.window_booking,\n    \n    case\n      when t0.gmv_excl_vat < 1000000 then 'a. 0-1M'\n      when t0.gmv_excl_vat < 2000000 then 'b. 1-2M'\n      when t0.gmv_excl_vat < 3000000 then 'c. 2-3M'\n      when t0.gmv_excl_vat < 4000000 then 'd. 3-4M'\n      when t0.gmv_excl_vat < 5000000 then 'e. 4-5M'\n      when t0.gmv_excl_vat < 6000000 then 'f. 5-6M'\n      when t0.gmv_excl_vat < 7000000 then 'g. 6-7M'\n      when t0.gmv_excl_vat < 8000000 then 'h. 7-8M'\n      when t0.gmv_excl_vat < 9000000 then 'i. 8-9M'\n      when t0.gmv_excl_vat < 10000000 then 'k. 9-10M'\n      else 'l. >=10M'\n    end as order_value_group,\n    case\n      when t0.window_booking <= 3 then 'a. 0-3 ngày'\n      when t0.window_booking <= 7 then 'b. 3-7 ngày'\n      when t0.window_booking <= 14 then 'c. 7-14 ngày'\n      when t0.window_booking <= 30 then 'd. 14-30 ngày'\n      when t0.window_booking <= 60 then 'e. 30-60 ngày'\n      else 'f. Trên 60 ngày'\n    end as window_booking_group\n  from flight_pfm t0\n  left join flight_promo_per_order fpo using (order_id)\n  group by all\n),\n\n-- === BUS \nraw_bus as (\n  select\n    partition_date,\n    'Bus' as service,\n    rft_date,\n    case when ifnull(coalesce(be_discount, discount_amount_partner_burn), 0) = 0 then 'No Promo' else coalesce(level1, 'N/A') end as level1,\n    case when ifnull(coalesce(be_discount, discount_amount_partner_burn), 0) = 0 then 'No Promo' else coalesce(level2, 'N/A') end as level2,\n    case when ifnull(coalesce(be_discount, discount_amount_partner_burn), 0) = 0 then 'No Promo' else coalesce(level3, 'N/A') end as level3,\n    case when ifnull(coalesce(be_discount, discount_amount_partner_burn), 0) = 0 then 'No Promo' else coalesce(coupon_title, 'N/A') end as promo_title,\n    customer_id as user_id,\n    count(distinct case when status_id = 4 then order_id end) as orders,\n    sum(case when status_id = 4 then ifnull(gmv, 0) - ifnull(commission, 0) + ifnull(commission_excl_vat, 0) else 0 end) as full_gmv_of_order,\n    sum(case when status_id = 4 then ifnull(commission_excl_vat, 0) else 0 end) as full_revenue_of_order,\n    sum(case when status_id = 4 then ifnull(be_discount, 0) - ifnull(discount_amount_partner_burn, 0) + ifnull(beone_spending, 0) else 0 end) as be_discount,\n    order_gmv,\n    window_booking,\n    -- === NEW CUSTOM order_value_group for Bus/Train\n    case\n      when order_gmv < 100000 then 'a. 0-100K'\n      when order_gmv < 200000 then 'b. 100K-200K'\n      when order_gmv < 300000 then 'c. 200K-300K'\n      when order_gmv < 400000 then 'd. 300K-400K'\n      when order_gmv < 500000 then 'e. 400K-500K'\n      when order_gmv < 600000 then 'f. 500K-600K'\n      when order_gmv < 700000 then 'g. 600K-700K'\n      when order_gmv < 800000 then 'h. 700K-800K'\n      when order_gmv < 900000 then 'i. 800K-900K'\n      when order_gmv < 1000000 then 'g. 900K-1M'\n      else 'k. >=1M'\n    end as order_value_group,\n    -- === NEW CUSTOM window_booking_group for Bus/Train\n    case\n      when window_booking <= 1 then 'a. 0-1 ngày'\n      when window_booking <= 3 then 'b. 1-3 ngày'\n      when window_booking <= 5 then 'c. 3-5 ngày'\n      when window_booking <= 7 then 'd. 5-7 ngày'\n      when window_booking <= 14 then 'e. 7-14 ngày'\n      when window_booking <= 30 then 'f. 14-30 ngày'\n      else 'g. Trên 30 ngày'\n    end as window_booking_group\n    from (\n    select\n      t0.*,\n      coupon_info.* except(coupon_id),\n      rft.rft_date,\n      date_diff(date(departure_time), partition_date, day) as window_booking,\n      ifnull(gmv, 0) - ifnull(commission, 0) + ifnull(commission_excl_vat, 0) as order_gmv\n    from `veep-production.ce_data.tb_bus_order` t0\n\n    left join (\n        select *\n        from rft\n        where service_type = 'Tix'\n    ) rft\n      on t0.customer_id = rft.user_id\n     and t0.partition_date = rft.rft_date\n\n    left join (\n        select *\n        from coupon_info\n        where service = 'Bus'\n    ) coupon_info\n      on cast(t0.be_coupon_id as string) = coupon_info.coupon_id\n\n    where t0.partition_date between start_date and end_date\n    )\n    group by all\n),\n\n-- === TRAIN (tương tự Bus)\nraw_train as (\n  select\n    partition_date,\n    'Train' as service,\n    rft_date,\n    case when t0.coupon_id = 0 then 'No Promo' else trim(split(t0.campaign_code, ' - ')[safe_offset(0)]) end as level1,\n    case when t0.coupon_id = 0 then 'No Promo' else trim(split(t0.campaign_code, ' - ')[safe_offset(1)]) end as level2,\n    case when t0.coupon_id = 0 then 'No Promo' else trim(split(t0.campaign_code, ' - ')[safe_offset(2)]) end as level3,\n    coalesce(coupon_title, 'No Promo') as promo_title,\n    buyer_id as user_id,\n    count(distinct case when t0.status = 'S' then t0.order_id end) as orders,\n    sum(case when t0.status = 'S' then ifnull(t0.gmv_incl_vat, 0) - ifnull(t0.total_be_vat, 0) else 0 end) as full_gmv_of_order,\n    sum(case when t0.status = 'S' then ifnull(t0.total_be_commission, 0) - ifnull(t0.total_be_vat, 0) else 0 end) as full_revenue_of_order,\n    sum(case when t0.status = 'S' then ifnull(t0.be_discount, 0) - ifnull(t0.discount_amount_partner_burn, 0) + ifnull(t0.beone_spending, 0) else 0 end) as be_discount,\n    order_gmv,\n    window_booking,\n        case\n      when order_gmv < 100000 then 'a. 0-100K'\n      when order_gmv < 200000 then 'b. 100K-200K'\n      when order_gmv < 300000 then 'c. 200K-300K'\n      when order_gmv < 400000 then 'd. 300K-400K'\n      when order_gmv < 500000 then 'e. 400K-500K'\n      when order_gmv < 600000 then 'f. 500K-600K'\n      when order_gmv < 700000 then 'g. 600K-700K'\n      when order_gmv < 800000 then 'h. 700K-800K'\n      when order_gmv < 900000 then 'i. 800K-900K'\n      when order_gmv < 1000000 then 'g. 900K-1M'\n      else 'k. >=1M'\n    end as order_value_group,\n    case\n      when window_booking <= 1 then 'a. 0-1 ngày'\n      when window_booking <= 3 then 'b. 1-3 ngày'\n      when window_booking <= 5 then 'c. 3-5 ngày'\n      when window_booking <= 7 then 'd. 5-7 ngày'\n      when window_booking <= 14 then 'e. 7-14 ngày'\n      when window_booking <= 30 then 'f. 14-30 ngày'\n      else 'g. Trên 30 ngày'\n    end as window_booking_group\n  from (\n    select \n      t0.*,\n      promo.* except (coupon_id),\n      rft.rft_date,\n      date_diff(date(departure_time), partition_date, day) as window_booking,\n      ifnull(gmv_incl_vat, 0) - ifnull(total_be_vat, 0) as order_gmv\n    from `veep-production.ce_data.bi_tb_train_order_detail` t0\n    left join (select * from rft where service_type = 'Train') rft\n      on t0.buyer_id = rft.user_id and t0.partition_date = rft.rft_date\n    left join (select * from coupon_info where service = 'Train') promo\n      on cast(t0.coupon_id as string) = promo.coupon_id\n    where t0.partition_date between start_date and end_date\n  ) t0\n  group by all\n),\n\n-- UNION + NORMALIZE + DAILY (giữ nguyên, thêm HAVING total_orders > 0)\nunion_all_service as (\n  select partition_date, service, level1, level2, level3, promo_title, rft_date, user_id,\n         orders, full_gmv_of_order, full_revenue_of_order, be_discount, order_value_group, window_booking_group\n  from raw_flight\n  union all\n  select partition_date, service, level1, level2, level3, promo_title, rft_date, user_id,\n         orders, full_gmv_of_order, full_revenue_of_order, be_discount, order_value_group, window_booking_group\n  from raw_bus\n  union all\n  select partition_date, service, level1, level2, level3, promo_title, rft_date, user_id,\n         orders, full_gmv_of_order, full_revenue_of_order, be_discount, order_value_group, window_booking_group\n  from raw_train\n),\n\npromo_normalized as (\n  select * except (promo_title),\n    case\n      when ifnull(promo_title, '') in ('', 'No Promo', 'N/A', 'Others') or strpos(ifnull(promo_title, ''), '+') = 0 then promo_title\n      else array_to_string(array(select trim(x) from unnest(split(promo_title, '+')) as x order by x), ' + ')\n    end as promo_title\n  from union_all_service\n),\n\ndaily as (\n  select\n    partition_date, service, level1, level2, level3, promo_title,\n    case when rft_date <= partition_date then 'New User' else 'Existing User' end as segment,\n    order_value_group, window_booking_group,\n    count(distinct case when orders > 0 then user_id end) as total_user,\n    sum(orders) as total_orders,\n    sum(full_gmv_of_order) as total_gmv,\n    sum(full_revenue_of_order) as total_revenue,\n    sum(be_discount) as be_discount\n  from promo_normalized\n  group by all\n  having sum(orders) > 0\n)\n\nselect * \nfrom daily\norder by partition_date desc, service, level1, level2, level3, promo_title, segment, order_value_group, window_booking_group;";


/* =========================================================
   1. GOOGLE SHEETS MENU
========================================================= */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('📊 Dashboard')
    .addItem('Promotion Dashboard', 'showDashboard')
    .addItem('Route Analysis', 'showRouteAnalysis')
    .addItem('Partner Analysis', 'showPartnerAnalysis')
    .addSeparator()
    .addItem('Refresh Promotion Data', 'refreshDashboardCache')
    .addItem('Enable Daily Promotion Refresh', 'createRefreshTrigger')
    .addToUi();
}


/* =========================================================
   2. PROMOTION DASHBOARD - SEPARATE HTML FILE
========================================================= */

function showDashboard() {
  const html = HtmlService
    .createHtmlOutputFromFile('PromotionDashboard')
    .setWidth(1700)
    .setHeight(950);

  SpreadsheetApp.getUi().showModalDialog(
    html,
    'Promotion Analytics Dashboard'
  );
}


function showRouteAnalysis() {
  promotionOpenAnalysisWebApp_(
    ROUTE_ANALYSIS_URL,
    'Route Analysis'
  );
}

function showPartnerAnalysis() {
  promotionOpenAnalysisWebApp_(
    PARTNER_ANALYSIS_URL,
    'Partner Analysis'
  );
}

function promotionOpenAnalysisWebApp_(url, title) {
  const safeUrl = JSON.stringify(url);

  const html = HtmlService.createHtmlOutput(`
    <script>
      window.open(${safeUrl}, '_blank');
      google.script.host.close();
    </script>
    <p>Opening ${title}...</p>
    <a href="${url}" target="_blank">Click here if the page does not open automatically.</a>
  `).setWidth(350).setHeight(100);

  SpreadsheetApp.getUi().showModalDialog(html, title);
}


/* =========================================================
   4. CACHE FILE
========================================================= */

function getPromotionCacheFile_() {
  const properties = PropertiesService.getScriptProperties();
  let fileId = properties.getProperty(PROMOTION_CACHE_PROPERTY);

  if (fileId) {
    try {
      const existingFile = DriveApp.getFileById(fileId);
      if (!existingFile.isTrashed()) return existingFile;
    } catch (error) {
      Logger.log('Promotion cache file unavailable. Creating a new one.');
    }
  }

  const newFile = DriveApp.createFile(
    PROMOTION_CACHE_FILE_NAME,
    JSON.stringify({ generatedAt: null, rows: [] }),
    MimeType.PLAIN_TEXT
  );

  properties.setProperty(PROMOTION_CACHE_PROPERTY, newFile.getId());
  return newFile;
}


function readPromotionCache_() {
  try {
    const file = getPromotionCacheFile_();
    const content = file.getBlob().getDataAsString();

    if (!content || !content.trim()) return null;

    const payload = JSON.parse(content);

    if (!payload || !Array.isArray(payload.rows)) return null;

    return {
      generatedAt: payload.generatedAt || null,
      count: payload.rows.length,
      rows: payload.rows
    };
  } catch (error) {
    Logger.log('Promotion cache read error: ' + (error.stack || error.message || error));
    return null;
  }
}


function writePromotionCache_(payload) {
  getPromotionCacheFile_().setContent(JSON.stringify(payload));
}


/* =========================================================
   5. PUBLIC DATA FUNCTIONS - CALLED BY HTML
========================================================= */

// Keep this function name because PromotionDashboard.html calls getSheetData().
function getSheetData() {
  const cached = readPromotionCache_();

  if (cached !== null && cached.rows.length > 0) {
    return cached;
  }

  // First open: create the cache by running BigQuery.
  refreshDashboardCache();

  const newCache = readPromotionCache_();

  if (newCache === null) {
    throw new Error('Unable to read Promotion cache after BigQuery query.');
  }

  return newCache;
}


// Keep this function name because PromotionDashboard.html calls refreshDashboardCache().
function refreshDashboardCache() {
  const lock = LockService.getScriptLock();

  try {
    lock.waitLock(30000);

    Logger.log('Promotion Dashboard: Executing BigQuery query.');

    const rawRows = executePromotionQuery_();

    // The SQL output field is named be_discount.
    // The dashboard frontend expects total_burn.
    const rows = rawRows.map(row => ({
      partition_date: row.partition_date,
      service: row.service,
      level1: row.level1,
      level2: row.level2,
      level3: row.level3,
      promo_title: row.promo_title,
      segment: row.segment,
      order_value_group: row.order_value_group,
      window_booking_group: row.window_booking_group,
      total_user: Number(row.total_user) || 0,
      total_orders: Number(row.total_orders) || 0,
      total_gmv: Number(row.total_gmv) || 0,
      total_revenue: Number(row.total_revenue) || 0,
      total_burn: Number(row.be_discount) || 0
    }));

    const payload = {
      generatedAt: new Date().toISOString(),
      count: rows.length,
      rows: rows
    };

    writePromotionCache_(payload);

    Logger.log('Promotion Dashboard: Cache updated. Rows = ' + rows.length);

    // Return refreshed rows directly to the dashboard.
    return payload;

  } catch (error) {
    Logger.log('Promotion refresh error: ' + (error.stack || error.message || error));
    throw error;

  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}


/* =========================================================
   6. BIGQUERY EXECUTION
========================================================= */

function executePromotionQuery_() {
  const request = {
    query: PROMOTION_QUERY,
    useLegacySql: false,
    timeoutMs: 10000,
    maxResults: 10000
  };

  let queryResults = BigQuery.Jobs.query(
    request,
    PROMOTION_BIGQUERY_PROJECT_ID
  );

  if (!queryResults.jobReference) {
    throw new Error('BigQuery did not return a job reference.');
  }

  const jobId = queryResults.jobReference.jobId;
  let jobLocation = queryResults.jobReference.location || null;

  Logger.log('Promotion BigQuery Job ID: ' + jobId);
  Logger.log('Promotion BigQuery Job Location: ' + jobLocation);

  if (!jobLocation) {
    const jobInfo = BigQuery.Jobs.get(
      PROMOTION_BIGQUERY_PROJECT_ID,
      jobId
    );

    if (jobInfo.jobReference) {
      jobLocation = jobInfo.jobReference.location || null;
    }
  }

  const queryOptions = {
    timeoutMs: 10000,
    maxResults: 10000
  };

  if (jobLocation) queryOptions.location = jobLocation;

  let retryCount = 0;
  const maxRetries = 300;

  while (!queryResults.jobComplete) {
    if (retryCount >= maxRetries) {
      throw new Error(
        'Promotion BigQuery query timeout. Job ID: ' + jobId
      );
    }

    Utilities.sleep(1000);
    retryCount++;

    queryResults = BigQuery.Jobs.getQueryResults(
      PROMOTION_BIGQUERY_PROJECT_ID,
      jobId,
      queryOptions
    );
  }

  if (queryResults.errors && queryResults.errors.length > 0) {
    throw new Error(
      'Promotion BigQuery query error: ' +
      JSON.stringify(queryResults.errors)
    );
  }

  const allRows = [];
  let schema = queryResults.schema;

  appendPromotionBigQueryRows_(
    allRows,
    queryResults.rows || [],
    schema
  );

  let pageToken = queryResults.pageToken;

  while (pageToken) {
    const nextPageOptions = {
      pageToken: pageToken,
      maxResults: 10000,
      timeoutMs: 10000
    };

    if (jobLocation) nextPageOptions.location = jobLocation;

    const nextPage = BigQuery.Jobs.getQueryResults(
      PROMOTION_BIGQUERY_PROJECT_ID,
      jobId,
      nextPageOptions
    );

    if (!schema && nextPage.schema) schema = nextPage.schema;

    appendPromotionBigQueryRows_(
      allRows,
      nextPage.rows || [],
      schema
    );

    pageToken = nextPage.pageToken;
  }

  Logger.log('Promotion BigQuery completed. Total rows = ' + allRows.length);
  return allRows;
}


function appendPromotionBigQueryRows_(output, rows, schema) {
  if (!rows || rows.length === 0) return;

  if (!schema || !schema.fields) {
    throw new Error('Promotion BigQuery result schema is missing.');
  }

  const fields = schema.fields;

  rows.forEach(row => {
    const record = {};

    row.f.forEach((cell, index) => {
      const field = fields[index];
      record[field.name] = convertPromotionBigQueryValue_(
        cell.v,
        field.type
      );
    });

    output.push(record);
  });
}


function convertPromotionBigQueryValue_(value, type) {
  if (value === null || value === undefined) return null;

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
   7. DAILY AUTOMATIC REFRESH
========================================================= */

function createRefreshTrigger() {
  ScriptApp.getProjectTriggers().forEach(trigger => {
    if (trigger.getHandlerFunction() === 'refreshDashboardCache') {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger('refreshDashboardCache')
    .timeBased()
    .everyDays(1)
    .atHour(6)
    .create();

  SpreadsheetApp.getUi().alert(
    'Đã bật tự động làm mới Promotion cache mỗi ngày lúc 6h sáng.'
  );
}


/* =========================================================
   8. MANUAL TEST
========================================================= */

function testPromotionCache() {
  const payload = getSheetData();

  Logger.log('Generated at: ' + payload.generatedAt);
  Logger.log('Rows: ' + payload.count);
}
