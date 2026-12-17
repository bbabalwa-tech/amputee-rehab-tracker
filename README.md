# Amputee Rehab Tracker

The Amputee Rehab Tracker is a patient tracking and follow-up register for
amputee rehabilitation in South Africa. It is built for rehab NGOs and private
prosthetist practices. It solves one problem: making sure every patient is
contacted on schedule after they are fitted with a prosthesis, so the clinic
always knows who is due for a check-in, who has gone quiet, and whether their
device is still working.

## Why this exists

A 2025 study of prosthesis abandonment in the Eastern Cape found that 74% of
abandonment came from two causes: a socket that no longer fits well (51%) and
damaged components (23%). Both can be caught early by a scheduled phone call
or visit at week 2, week 6 and month 3 after fitting, which is what the
study's authors recommend. South Africa has no provincial or national
register of amputees or the prostheses they were given. This tool makes the
scheduled contact happen and keeps a record of it.

## How it is built

- **Google Sheets** holds the data. Each clinic gets its own spreadsheet with
  three tabs: Patients, Followups and Audit Log.
- **Google Apps Script** is the backend: small programs that run inside
  Google's own servers, attached to the Google account, and do all the reading
  and writing to the Sheet. Nobody edits the Sheet by hand.
- **GitHub Pages** hosts the screens people use (the frontend). The dashboard
  is live at <https://bbabalwa-tech.github.io/amputee-rehab-tracker/>.
- The screens are plain HTML, CSS and JavaScript, with no frameworks.
- There is no server to rent, patch or maintain. Google and GitHub run
  everything.

## Status

V1 is in development.

Built so far:

- A backend function that adds a new patient to the Patients tab and writes a
  matching entry to the Audit Log tab every time it does.
- That backend is deployed as a web app (a web address that other programs
  can send patient details to).
- It has been tested end to end from the Apps Script editor and from the
  command line. A request with a missing phone number is rejected and writes
  nothing.
- A backend function that works out the dashboard numbers, also served by the
  web app, with 12 offline tests.
- The dashboard page: four tiles (active patients, due in the next 7 days,
  more than 7 days late, 30-day contact success rate) and a table of patients
  needing contact, most overdue first.
- Continuous integration (CI): GitHub runs the tests, the linter and the
  formatting check on every push and every pull request.

Coming next:

- Patient record: one patient's details and full follow-up history.
- Follow-up form: log the result of each call or visit.
- Scheduling trigger: a daily job that creates each patient's week 2, week 6,
  month 3, month 6 and year 1 follow-ups from their fitting date.

The full V1 plan is in the
[V1 build spec](https://claude.ai/artifact/Fm5Bq1CFFaVpWYRzLkySze).

## Repository layout

- `index.html`, `style.css` and `app.js` are the dashboard page. GitHub Pages
  serves them from the root of the `main` branch. The web app address and
  clinic name are set at the top of `app.js`.
- `/backend/` holds the Apps Script code, its offline tests and the
  step-by-step deployment guide.
- `/.github/workflows/test.yml` is the CI workflow.
- `package.json` pins the developer tools (ESLint and Prettier) and lists the
  commands below.

## Getting started

If you want to run this yourself, follow
[backend/DEPLOYMENT.md](backend/DEPLOYMENT.md). It walks through setting up
the Apps Script project, giving it permission to use your Sheet, deploying it
as a web app, and testing it.

## Development

You need [Node.js](https://nodejs.org/) 22 or newer. From the repo folder:

```sh
npm install           # once: installs ESLint and Prettier (developer tools only)
npm test              # runs the backend tests (needs no install)
npm run lint          # checks the code for mistakes with ESLint
npm run format        # formats every file with Prettier
npm run format:check  # reports unformatted files without changing them
```

The CI workflow runs the tests, the linter and the formatting check on every
push and every pull request. A pull request should only be merged when all of
them pass.

To see the dashboard locally, open `index.html` in a browser. It reads the
live demo web app set at the top of `app.js`.

## Code style

Formatting is handled by [Prettier](https://prettier.io/), set up in
`.prettierrc.json` (100 characters per line, 2-space indents, double quotes).
Files it must leave alone are listed in `.prettierignore`. To format
everything:

```sh
npx prettier --write .
```

Linting is handled by [ESLint](https://eslint.org/), set up in
`.eslintrc.json`. It uses ESLint's recommended rules and knows about the
Apps Script services (`SpreadsheetApp`, `Session` and so on) so `Code.gs`
lints cleanly.

## Security and POPIA notice

The current web app accepts requests from anyone who has its address, with no
sign-in, and the public dashboard page shows patient names and phone numbers
to anyone who opens it. Until access control is added later in the build, use
it only with made-up test patients. Never enter a real patient's details.
This is tracked publicly as
[GitHub issue #3](https://github.com/bbabalwa-tech/amputee-rehab-tracker/issues/3)
and must be closed before any demo with real data.

POPIA is South Africa's Protection of Personal Information Act. Health data
is special personal information under that Act, so the system is designed to
meet it from the start: a signed operator agreement with each clinic before
any real data goes in, patient consent, an audit log of every access, two-step
sign-in for every user, and a separate spreadsheet per clinic. Section 5 of the
[V1 build spec](https://claude.ai/artifact/Fm5Bq1CFFaVpWYRzLkySze) lists the
full requirements.

## Ownership

Built and maintained by Babalwa Bam under Mbuyi Works (Pty) Ltd. All rights
reserved.

## Contact

Babalwa Bam, blossworkflows@gmail.com
