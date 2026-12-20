# Amputee Rehab Tracker

The Amputee Rehab Tracker is a patient tracking and follow-up register for
amputee rehabilitation in South Africa. It is built for rehab NGOs and private
prosthetist practices. It solves one problem: making sure every patient is
contacted on schedule after they are fitted with a prosthesis, so the clinic
always knows who is due for a check-in, who has gone quiet, and whether their
device is still working.

## Why this exists

A 2026 peer-reviewed study of lower limb prosthesis abandonment in the Eastern
Cape (Goxo, Visagie and Ned, Canadian Prosthetics and Orthotics Journal, Vol 9,
Issue 1, published 29 April 2026, DOI
[10.33137/cpoj.v9i1.47107](https://doi.org/10.33137/cpoj.v9i1.47107), full
text at [PMC13317888](https://pmc.ncbi.nlm.nih.gov/articles/PMC13317888/))
interviewed 43 non-users of a prosthesis from 92 people contacted across three
Eastern Cape public prosthetic centres between 28 July and 22 August 2025.

51% of non-users said their socket no longer fit well. 23% said their device
was damaged. Together these two causes accounted for 74% of abandonment
(combined from Table 2 of the paper).

The same survey recovered 39 unused prostheses and 190 potentially reusable
components across just three centres, devices that could re-enter service if
there was a working tracking system.

The study calls for "investment in strengthening follow-up systems for
preventive maintenance to reduce abandonment and facilitate recovery of unused
prostheses."

This tracker is that follow-up system. It schedules structured contact after
fitting (the Week 2, Week 6 and Month 3 intervals used here reflect common
clinical practice, not a schedule prescribed by the study), captures socket
fit, device use, pain, skin damage and action needed on each contact, and
flags any patient who has gone quiet so they don't fall through the cracks.

South Africa has no provincial or national register of amputees or the
prostheses they were given. Visagie and colleagues (African Journal of
Disability, Vol 14, 2025) name this gap directly: "an additional barrier is the
lack of provincial and national databases with information on the number of
people with amputations, prostheses issued and components used." Source:
"[Health systems solutions to prosthetic service delivery obstacles in a low-resource setting](https://doi.org/10.4102/ajod.v14i0.1837)",
African Journal of Disability.

Related evidence of system-level device accountability failure. On 29 May
2025, The Herald (Eastern Cape) reported that more than R300,000 in suspected
stolen medical equipment and copper cables, including crutches still in their
original packaging and unused wheelchairs, were found at a scrap metal
dealership in Kariega during a sting operation. Source:
"[How did wheelchairs, crutches end up at scrapyard?](https://theherald.co.za/news/2025-05-29-how-did-wheelchairs-crutches-end-up-at-scrapyard/)",
The Herald, 29 May 2025.

## How it is built

- **Google Sheets** holds the data. Each clinic gets its own spreadsheet with
  four tabs: Patients, Followups, Audit Log, and Staff (the list of people
  allowed to use the tracker).
- **Google Apps Script** is the backend: small programs that run inside
  Google's own servers, attached to the Google account, and do all the reading
  and writing to the Sheet. Nobody edits the Sheet by hand.
- **GitHub Pages** hosts the screens people use (the frontend). The dashboard
  is live at <https://bbabalwa-tech.github.io/amputee-rehab-tracker/>.
- **Sign in with Google** controls access. Staff sign in on the dashboard
  page, and the backend checks their Google sign-in and the Staff tab before
  it reads or writes anything.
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
  web app, with 15 offline tests.
- The dashboard page: five tiles (active patients, due in the next 7 days,
  recently due (1 to 7 days late), more than 7 days late, 30-day contact
  success rate) and a table of patients needing contact, most urgent first.
  The table lists every late follow-up, more than 7 days late (Warm Coral
  **Overdue** or Critical Red **Critical** badge) and 1 to 7 days late
  (Sunshine **Recently due** badge), then every follow-up due in the next 7
  days (Deep Atlantic outlined **Due soon** badge), so a call can be logged
  before it is late.
- Continuous integration (CI): GitHub runs the tests, the linter and the
  formatting check on every push and every pull request.
- Access control: Google sign-in on the dashboard, and an allow list of staff
  in the Staff tab. Anyone not on the list is refused, and refused sign-ins
  are written to the Audit Log. Covered by 20 offline tests.
- An interactive dashboard: search the table by name, phone or practitioner,
  filter it by practitioner, click a tile to see the patients behind its
  number, and log a call from any table row with its **Log call** button,
  which asks "Did you reach them?" (Reached, Partly or No answer). Short
  messages at the bottom of the screen confirm each save.
- An `addFollowup` endpoint, live once the web app is redeployed: it adds a
  follow-up row inside the Followups Table, checks every value against the
  Sheet's dropdown choices, and writes a matching Audit Log entry. The
  dashboard's call buttons use it.
- Dates stored as real dates: new rows save dates as real date cells (shown
  as dd/mm/yyyy), and two one-time functions convert the dates already in
  the Patients and Followups tabs. 58 offline tests in all.
- The patient record page (live once the backend is redeployed): click a
  patient's name on the dashboard to see their details, status and every
  follow-up, newest first. Staff can edit any detail in place (with
  dropdowns, dd/mm/yyyy dates and checks before saving) and add a
  follow-up from the same page. Opening a record and every edit are
  written to the Audit Log. 117 offline tests in all.
- Daily scheduling trigger live: follow-ups auto-generate from
  fitting_date for every active patient. Each morning a job adds the week
  2, week 6, month 3, month 6 and year 1 follow-ups a patient does not
  have yet, and writes one summary row to the Audit Log. A follow-up more
  than 30 days past its date is left out, so old patients don't flood the
  list.
- Critical tier replaces the old label for the same rows everywhere: more than
  21 days late with no successful contact, shown with a small **i** that
  explains why it matters. 143 offline tests in all.
- Find any patient from the dashboard: the **Total active patients** tile
  opens every active patient, A to Z, with a search box (name, phone or
  practitioner). Each name opens that patient's record, whether or not
  they have a follow-up due. Every dashboard load is written to the
  Audit Log. 178 offline tests in all.
- Clinical observations on follow-ups: once a contact reached the patient
  (Reached or Partly reached), the Add a follow-up form on the patient page
  asks socket fit, device in use, pain, skin damage and action needed, all
  optional. Every follow-up in the history has an **Edit** button to change
  how the contact went, the method, the observations and the notes, so
  observations can be added later to calls logged from the dashboard. The
  panel shows who logged the contact, and an edit never changes that: the
  backend keeps `completed_by` and `completed_at` with whoever had the
  contact, and the Audit Log records who edited. 193 offline tests in all.
- Amputation side and level, and device tracking (Session 13): the old
  single amputation level is split into Side (Left, Right, Bilateral, Not
  recorded), Level and, for a bilateral patient, Second side level, with a
  one-off migration that keeps the old values. A new Devices tab records
  every prosthesis, walker, crutches or wheelchair a patient is given, and
  the patient page shows the current device as a card (with days in
  service), the device history with status badges, an **Add device** form
  and a **Change status** panel. Who fitted a device can never be changed
  by an edit. 218 offline tests in all.
- The Insights page (Session 14), for the clinic coordinator: charts of the
  patient mix (amputation levels and causes, with a data quality line for
  missing sides, levels and causes), the device inventory (devices in the
  field, every device by status, and why devices left service, with the two
  reasons from the Eastern Cape study highlighted) and operational health
  week by week (contact success rate against an 80% target, overdue and
  critical follow-ups, and follow-ups scheduled against completed). A date
  range picker covers the last 30 or 90 days, 12 months, all time or a
  custom range. Pressing any bar or point lists the patients behind it, and
  each chart can be copied as a picture for team meetings. The backend sends
  counts only and logs every view in the Audit Log. 238 offline tests in all.
- The Add patient page (Session 14.5): an **Add patient** button in every
  page's header opens a form, grouped like the patient record (Personal,
  Care, Amputation and fitting, Consent), where only full name and primary
  phone are required. Second side level shows only for a Bilateral patient
  and the consent date only once consent is Yes (the patient record now
  hides it the same way). Saving opens the new
  patient's record. The backend now starts a new patient as active, refuses
  a field that is not a Patients column, and logs `create_patient` in the
  Audit Log. 261 offline tests in all.

The full V1 plan is in the
[V1 build spec](https://claude.ai/artifact/Fm5Bq1CFFaVpWYRzLkySze).

## Repository layout

- `index.html` and `app.js` are the dashboard page, `patient.html` and
  `patient.js` are the patient record page, `insights.html` and
  `insights.js` are the Insights page, and `new-patient.html` and
  `new-patient.js` are the Add patient page. All four use `style.css` and
  `shared.js` (sign-in, talking to the backend, messages, dd/mm/yyyy date
  boxes, the patient dropdown values and date formatting). The brand colours, fonts, shadows and motion are set once as
  variables at the top of `style.css`. GitHub Pages serves them from the root of the `main` branch.
  The web app address, the clinic name and the Google sign-in client ID are
  set at the top of `shared.js`.
- `/backend/` holds the Apps Script code, the offline tests (including
  `backend/tests/page.test.js`, `backend/tests/patient-page.test.js` and
  `backend/tests/new-patient-page.test.js`, which test the pages' own logic) and the step-by-step deployment guide.
- `/vendor/chartjs/` holds Chart.js, the chart library the Insights page
  uses, served from this site. See "Third-party libraries" below.
- `/fonts/` holds the brand font files (Archivo and Public Sans) and their
  licences. The pages load them from here, not from Google Fonts. See
  "Third-party fonts" below.
- `/.github/workflows/test.yml` is the CI workflow.
- `package.json` pins the developer tools (ESLint and Prettier) and lists the
  commands below. `eslint.config.js` holds the ESLint settings.

## Getting started

If you want to run this yourself, follow
[backend/DEPLOYMENT.md](backend/DEPLOYMENT.md). It walks through setting up
the Apps Script project, giving it permission to use your Sheet, creating the
Google sign-in client ID, setting up the Staff tab, deploying it as a web app,
and testing it.

## Development

You need [Node.js](https://nodejs.org/) 22 or newer. From the repo folder:

```sh
npm install           # once: installs ESLint and Prettier (developer tools only)
npm test              # runs the offline tests (needs no install)
npm run lint          # checks the code for mistakes with ESLint
npm run format        # formats every file with Prettier
npm run format:check  # reports unformatted files without changing them
```

The CI workflow runs the tests, the linter and the formatting check on every
push and every pull request. A pull request should only be merged when all of
them pass.

The pages only work from <https://bbabalwa-tech.github.io>, because
Google sign-in only runs on the web addresses listed for the client ID in
Google Cloud. Opening `index.html` straight from your computer shows the page,
but the sign-in button will not work there.

After signing in, the Google sign-in token is kept in the browser tab's
session storage, so moving from the dashboard to a patient record does not
ask again. It is removed on **Sign out**, when the tab closes, and when it
expires (Google tokens last about an hour).

## Code style

Formatting is handled by [Prettier](https://prettier.io/), set up in
`.prettierrc.json` (100 characters per line, 2-space indents, double quotes).
Files it must leave alone are listed in `.prettierignore`. To format
everything:

```sh
npx prettier --write .
```

Linting is handled by [ESLint](https://eslint.org/) 9, set up in
`eslint.config.js`. It uses ESLint's recommended rules and tells ESLint where
each file runs: `Code.gs` gets only the Apps Script services
(`SpreadsheetApp`, `Session` and so on), the page scripts get the browser, and the
tests get Node.js. `npm run lint` fails on any warning as well as any error.

## Security and POPIA notice

The web app only answers people who sign in with Google and are active on
the clinic's Staff tab
([GitHub issue #3](https://github.com/bbabalwa-tech/amputee-rehab-tracker/issues/3),
closed by the sign-in lock-down). Even so, use only made-up test patients
until the POPIA steps below are in place. Never enter a real patient's
details before then.

POPIA is South Africa's Protection of Personal Information Act. Health data
is special personal information under that Act, so the system is designed to
meet it from the start: a signed operator agreement with each clinic before
any real data goes in, patient consent, an audit log of every access, two-step
sign-in for every user, and a separate spreadsheet per clinic. Section 5 of the
[V1 build spec](https://claude.ai/artifact/Fm5Bq1CFFaVpWYRzLkySze) lists the
full requirements.

## Third-party fonts

The pages use two fonts, stored in `/fonts/` and served from this site so no
visitor's details go to a font company. Both are licensed under the SIL Open
Font License, Version 1.1, which allows using, copying and sharing them,
including in a product that is sold, as long as the licence and copyright
notice stay with the font files and the fonts are not sold on their own.

- **Archivo**: Copyright 2020 The Archivo Project Authors
  (https://github.com/Omnibus-Type/Archivo). Licence:
  [fonts/OFL-Archivo.txt](fonts/OFL-Archivo.txt).
- **Public Sans**: Copyright 2015 The Public Sans Project Authors
  (https://github.com/uswds/public-sans). Licence:
  [fonts/OFL-PublicSans.txt](fonts/OFL-PublicSans.txt).

The `.woff2` files are the "latin" and "latin-ext" files Google Fonts serves
for these families (variable fonts, every weight in one file), downloaded on
19 December 2026. The licence text is at https://openfontlicense.org.

## Third-party libraries

The Insights page draws its charts with **Chart.js** version 4.6.3
(https://www.chartjs.org), stored in `/vendor/chartjs/` and served from this
site, not from a CDN, so no visitor's details go to another company.

- **Chart.js**: Copyright (c) 2014-2024 Chart.js Contributors. Released
  under the MIT License, which allows using, copying, changing and selling
  it, as long as the copyright and licence notice stay with it. Licence:
  [vendor/chartjs/LICENSE.md](vendor/chartjs/LICENSE.md). Where the file
  came from and how to update it: [vendor/chartjs/README.md](vendor/chartjs/README.md).

## Ownership

Built and maintained by Babalwa Bam under Mbuyi Works (Pty) Ltd. All rights
reserved.

## Contact

Babalwa Bam, blossworkflows@gmail.com
