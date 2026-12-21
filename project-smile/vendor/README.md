# Third-party code

Both libraries are copied here unchanged from npm, so the tool never loads code from anyone else's server.

| File | Library | Version | Licence | Used for |
| --- | --- | --- | --- | --- |
| `qrcode-generator.js` | [qrcode-generator](https://www.npmjs.com/package/qrcode-generator) by Kazuhiko Arase (`dist/qrcode.js`) | 2.0.4 | MIT (in the file's header) | Drawing the QR codes on the cards and the scanner-link QR, on Google's side |
| `jsQR.js` | [jsQR](https://www.npmjs.com/package/jsqr) by Cosmo Wolfe (`dist/jsQR.js`) | 1.4.0 | Apache 2.0 (`jsQR-LICENSE.txt`) | Reading QR codes from the camera and from photos, in the browser |

The build (`npm run build`) puts `qrcode-generator.js` at the end of `Code.gs` and `jsQR.js` inside `Scanner.html`.

To update one, download the new version from npm, replace the file, update the table above and run `npm run build && npm test`.
