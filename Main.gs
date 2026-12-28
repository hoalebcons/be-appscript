/**
 * Marketplace Analytics - Single Web App entry point.
 * Each dashboard remains isolated in its own HTML frame.
 */
function doGet(e) {
  const view = e && e.parameter ? e.parameter.view : '';
  const pages = {
    promotion: { file: 'PromotionDashboard', title: 'Promotion Analytics' },
    route: { file: 'RouteDashboard', title: 'Route Analytics' },
    partner: { file: 'PartnerDashboard', title: 'Partner Analytics' }
  };

  if (view && pages[view]) {
    return HtmlService.createHtmlOutputFromFile(pages[view].file)
      .setTitle(pages[view].title)
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  const template = HtmlService.createTemplateFromFile('MainDashboard');
  template.webAppUrl = ScriptApp.getService().getUrl();

  return template.evaluate()
    .setTitle('Marketplace Analytics')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Optional Google Sheets menu for opening the unified dashboard. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Marketplace Analytics')
    .addItem('Open Dashboard', 'showMarketplaceDashboard')
    .addItem('Refresh Promotion Data', 'refreshPromotionDashboardCache')
    .addItem('Refresh Route Data', 'refreshRouteDashboardCache')
    .addItem('Refresh Partner Data', 'refreshPartnerDashboardCache')
    .addItem('Enable Daily Promotion Refresh', 'createPromotionRefreshTrigger')
    .addToUi();
}

function showMarketplaceDashboard() {
  const template = HtmlService.createTemplateFromFile('MainDashboard');
  template.webAppUrl = ScriptApp.getService().getUrl();
  const html = template.evaluate()
    .setWidth(1700)
    .setHeight(950);
  SpreadsheetApp.getUi().showModalDialog(html, 'Marketplace Analytics');
}

/** Daily refresh for Promotion data. */
function createPromotionRefreshTrigger() {
  ScriptApp.getProjectTriggers().forEach(trigger => {
    if (trigger.getHandlerFunction() === 'refreshPromotionDashboardCache') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger('refreshPromotionDashboardCache')
    .timeBased()
    .everyDays(1)
    .atHour(6)
    .create();
  SpreadsheetApp.getUi().alert('Đã bật Promotion cache refresh mỗi ngày lúc 6h sáng.');
}
