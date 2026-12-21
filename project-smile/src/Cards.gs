/* QR cards. Each QR code holds only the card ID (like SM0012), so a lost card
 * gives nothing away; print a new one with the same ID.
 *
 * The codes are drawn here, on Google's side, by the QR library bundled with
 * this script (no outside service sees the IDs), as small GIF images. */

/** Menu: Print QR cards. */
function showCardsDialog() {
  requireAdmin_();
  const html = HtmlService.createHtmlOutputFromFile('Cards').setWidth(980).setHeight(720);
  SpreadsheetApp.getUi().showModalDialog(html, 'Print QR cards');
}

/** Cards dialog: who can have a card. */
function cardsList() {
  requireAdmin_();
  const classes = readClasses_();
  return {
    centres: centresOf_(classes),
    people: readPeople_()
      .filter(function (p) { return p.active; })
      .map(function (p) {
        return { id: p.id, name: p.name, role: p.role, centres: p.centres, addedOn: p.addedOn };
      }),
  };
}

/** Cards dialog: the printable page for the chosen IDs. */
function cardsHtml(ids) {
  requireAdmin_();
  if (!Array.isArray(ids) || !ids.length) throw new Error('Tick at least one person.');
  const wanted = {};
  ids.forEach(function (id) { wanted[String(id).toUpperCase()] = true; });
  const people = readPeople_().filter(function (p) { return wanted[p.id]; });
  return cardsPage_(people, readSettings_());
}

/** A QR code as a GIF data URL. cellSize is pixels per square. */
function qrDataUrl_(text, cellSize) {
  // Type 0 picks the smallest size that fits; 'M' survives a little wear and tear.
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  return qr.createDataURL(cellSize || 8, 4);
}

/**
 * A complete printable page: credit-card sized cards (85.6 x 54 mm), ten to
 * an A4 sheet, with light cut lines. Works on its own when downloaded.
 */
function cardsPage_(people, settings) {
  const cards = people.map(function (p) {
    return '<div class="card">' +
      '<img class="qr" alt="QR code for card ' + escapeHtml_(p.id) + '" src="' + qrDataUrl_(p.id, 8) + '">' +
      '<div class="info">' +
      '<div class="prog">' + escapeHtml_(settings.programme) + '</div>' +
      (settings.namesOnCards ? '<div class="name">' + escapeHtml_(p.name) + '</div>' : '') +
      '<div class="id">' + escapeHtml_(p.id) + '</div>' +
      '<div class="hint">Scan at the door to check in</div>' +
      '</div></div>';
  }).join('\n');
  return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<title>' + escapeHtml_(settings.programme) + ' cards</title>' +
    '<style>' +
    '@page { size: A4 portrait; margin: 8mm; }' +
    'body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111; background: #fff; }' +
    '.sheet { display: grid; grid-template-columns: repeat(2, 85.6mm); grid-auto-rows: 54mm; gap: 2mm 6mm; justify-content: center; }' +
    '.card { box-sizing: border-box; width: 85.6mm; height: 54mm; border: 0.3mm dashed #999; border-radius: 3mm;' +
    ' display: flex; align-items: center; gap: 4mm; padding: 4mm; break-inside: avoid; page-break-inside: avoid; }' +
    '.qr { width: 36mm; height: 36mm; image-rendering: pixelated; flex: none; }' +
    '.info { min-width: 0; }' +
    '.prog { font-size: 9pt; font-weight: bold; text-transform: uppercase; letter-spacing: 0.04em; color: #444; }' +
    '.name { font-size: 13pt; font-weight: bold; margin-top: 2mm; overflow-wrap: anywhere; }' +
    '.id { font-size: 15pt; font-family: "Courier New", monospace; font-weight: bold; margin-top: 2mm; letter-spacing: 0.05em; }' +
    '.hint { font-size: 8pt; color: #444; margin-top: 2mm; }' +
    '@media screen { body { padding: 16px; background: #eee; } .card { background: #fff; } }' +
    '</style></head><body><div class="sheet">\n' + cards + '\n</div></body></html>';
}
