# Chart.js (vendored)

The Insights page draws its charts with [Chart.js](https://www.chartjs.org),
version **4.6.3**, released under the MIT License (see `LICENSE.md` in this
folder).

The file is served from this site rather than from a CDN (a public file
server such as jsDelivr). A CDN would see the IP address of every clinic
visitor who opens the Insights page, which is the same leak the self-hosted
fonts avoid (see "Third-party fonts" in the main README).

- `chart.umd.min.js` is `dist/chart.umd.min.js` from the npm package
  `chart.js@4.6.3`, copied unchanged on 20 December 2026. Its SHA-256 is
  `aa7281a46b2bee72d57d87f710ff7d4e085b6c44681b0eb79556dd2513c96ea8`.
  The last line names a source map (`chart.umd.min.js.map`) that is not
  copied here; browsers only look for it when the developer tools are open.
- `LICENSE.md` is the package's licence file, unchanged.

To update: download the newer package (`npm pack chart.js@4`), copy the
same two files over these, update the version, date and SHA-256 above and
in the main README, then check the Insights page.

ESLint and Prettier skip this folder (see `eslint.config.js` and
`.prettierignore`), because the file is someone else's, already minified.
