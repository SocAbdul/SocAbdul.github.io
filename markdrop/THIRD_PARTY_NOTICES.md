# Third-party notices

Markdrop bundles the following libraries for offline use.

| Library | Version | License | Bundled files | License text |
| --- | --- | --- | --- | --- |
| [PDF.js](https://github.com/mozilla/pdf.js) | 4.10.38 | Apache-2.0 | `vendor/pdfjs/pdf.min.mjs`, `vendor/pdfjs/pdf.worker.min.mjs` | [License](./vendor/licenses/pdfjs-LICENSE) |
| PDF.js predefined CMaps | 4.10.38 | BSD-3-Clause (Adobe) | `vendor/pdfjs/cmaps.zip` (unmodified CMaps packed into one archive, including their license) | [License](./vendor/licenses/pdfjs-cmaps-LICENSE) |
| [SheetJS Community Edition](https://sheetjs.com/) | 0.20.3 | Apache-2.0 | `vendor/xlsx.js` | [License](./vendor/licenses/xlsx-LICENSE) |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.4 | MIT | `vendor/fflate.js` | [License](./vendor/licenses/fflate-LICENSE) |
| [parse5](https://github.com/inikulin/parse5) | 8.1.1 | MIT | `vendor/parse5.js` | [License](./vendor/licenses/parse5-LICENSE) |
| [entities](https://github.com/fb55/entities), used by parse5 | 9.0.1 | BSD-2-Clause | `vendor/parse5.js` | [License](./vendor/licenses/entities-LICENSE) |

SheetJS, fflate and parse5 were bundled into standalone ES modules with esbuild. PDF.js files are the unmodified legacy builds distributed by the `pdfjs-dist` package.
