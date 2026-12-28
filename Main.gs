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
    .createMenu('Dashboard')
    .addItem('Open', 'showMarketplaceDashboard')
    .addToUi();
}

function showMarketplaceDashboard() {
  const dashboardUrl = 'https://script.google.com/a/macros/be.xyz/s/AKfycbznga04IGYAWErD2ZNNIYep5SK-umQhiJghfw1-XxXylY_LLN8pr1BW4qFKg_5wp1rL9g/exec';
  const safeUrl = JSON.stringify(dashboardUrl);

  const html = HtmlService.createHtmlOutput(
    '<!DOCTYPE html><html><head><base target="_top"></head><body>' +
    '<p>Opening Marketplace Dashboard...</p>' +
    '<p><a href="' + dashboardUrl + '" target="_blank">Click here if the dashboard does not open automatically.</a></p>' +
    '<script>' +
    'window.open(' + safeUrl + ', "_blank");' +
    'google.script.host.close();' +
    '</script>' +
    '</body></html>'
  ).setWidth(380).setHeight(110);

  SpreadsheetApp.getUi().showModalDialog(html, 'Dashboard');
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
