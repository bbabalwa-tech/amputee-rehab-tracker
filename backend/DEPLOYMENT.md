# Backend deployment

The backend is a standalone Google Apps Script project called
**Amputee Rehab Tracker Backend**, owned by the Bloss Google account
(blossworkflows@gmail.com). The source of truth for its code is
`backend/Code.gs` in this repo. The copy inside Apps Script is pasted from here.

## Web app URL

**Demo Clinic:** `https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec`

The URL ends in `/exec`. Since the sign-in lock-down (GitHub issue #3), the
URL alone gives nobody access: every request must carry a Google sign-in
token for an email that is active on the **Staff** tab of the Sheet.

- **POST** (what the dashboard page sends) runs `doPost`. The body says what
  to do (`getDashboard`, `addPatient` or `addFollowup`) and carries the
  sign-in token. See "What this web app accepts" below.
- **GET** (opening the URL in a browser) runs `doGet`, which always answers
  with a refusal and shows no patient data.

## What this web app accepts

Every request is a POST whose body is one JSON object. Every body carries
`id_token`, the Google sign-in token of a staff member who is active on the
Staff tab. Without it nothing is read or written. The `action` field says
what to do:

| `action`             | What it does                                      | Other fields in the body           | Answer when it works                                         |
| -------------------- | ------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| `getDashboard`       | Reads the numbers and lists for the dashboard     | none                               | `ok: true` with the counts and patient lists                 |
| `addPatient`         | Adds one row to the **Patients** tab              | `patient`: the patient's fields    | `ok: true` and the new `patient_id`                          |
| `addFollowup`        | Adds one row to the **Followups** tab             | `followup`: the follow-up's fields | `ok: true`, the new `followup_id` and `contact_logged`       |
| `getPatient`         | Reads one patient and all their follow-ups        | `patient_id`                       | `ok: true` and `patient`, with a `followups` list            |
| `updatePatient`      | Changes some of one patient's details             | `patient_id` and `changes`         | `ok: true`, `changed_fields` and the updated `patient`       |
| `updateFollowup`     | Changes some of one follow-up's fields            | `followup_id` and `changes`        | `ok: true`, `changed_fields` and the updated `followup`      |
| `logAgainstFollowup` | Logs a call on an existing planned follow-up      | `followup_id` and `contact`        | `ok: true`, `mode` (`updated` or `added`) and the `followup` |
| `addDevice`          | Adds one device to the **Devices** tab            | `patient_id` and `device`          | `ok: true`, the new `device_id` and the saved `device`       |
| `updateDevice`       | Changes some of one device's fields               | `device_id` and `changes`          | `ok: true`, `changed_fields` and the updated `device`        |
| (none)               | Same as `addPatient`, so older callers still work | `patient`                          | as for `addPatient`                                          |

Any other `action` is refused with "Unknown action" and nothing is written.

Since Session 8 the dashboard page writes as well as reads: the **Log call**
button on a table row sends `addFollowup` (since Session 8.1; Session 8 had
**Called ✓** and **Attempted** buttons that sent the same request).

Since Session 9 the patient record page (`patient.html`) sends
`getPatient` when it opens and `updatePatient` when someone saves an edited
field. It also sends `addFollowup` from its **Add a follow-up** form.

### `getPatient` and `updatePatient`

- **`getPatient`** answers with every column of the patient's row on the
  **Patients** tab, plus `followups`: every row of the **Followups** tab
  for that patient, newest `scheduled_date` first. Dates come back as
  `YYYY-MM-DD`. A `patient_id` that is not on the tab is refused with
  `code: "not_found"`. Each read adds a `view_patient` row to the
  **Audit Log** tab, because POPIA asks for a record of who looked at a
  patient's health information. The row names the patient and how many
  follow-ups were shown, not any of the details.
- **`updatePatient`** takes `changes`, an object of column names and new
  values, for example `{"full_name": "TEST New Name"}`. It refuses the
  whole request, and writes nothing, if any value is wrong: an unknown
  column, a column the server fills (`patient_id`, `created_at`,
  `created_by`, `updated_at`), a date that is not `YYYY-MM-DD`, a dropdown
  value that is not one of the Sheet's choices (`status` is one of
  `active`, `inactive`, `deceased`, `lost_to_follow_up`), a distance that
  is not above 0, or an empty `full_name` or `primary_phone`. Only the
  cells that really change are written, plus `updated_at`. Each save adds
  an `update_patient` row to the **Audit Log** tab naming the fields that
  changed (not their old or new values).
- Both go through the same sign-in and Staff tab check as every other
  action. Any active staff member can read and edit any patient.

### `updateFollowup` and `logAgainstFollowup` (Session 11.5)

- **`updateFollowup`** works like `updatePatient`, for one row of the
  **Followups** tab. `changes` is an object of column names and new
  values, for example `{"scheduled_date": "2027-01-05"}`. It refuses the
  whole request, and writes nothing, if any value is wrong: a field that is
  not one of the editable follow-up fields, `followup_id` or `patient_id`
  (a follow-up can't be moved to another patient), a date that is not
  `YYYY-MM-DD`, a dropdown value that is not one of the Sheet's choices,
  an emptied `scheduled_date` or `followup_type`, or a call result with no
  `contact_attempted_date`. Only the cells that really change are written.
  `completed_by` and `completed_at` say who had the contact (since v10):
  they are filled only when a call is first logged on a row, a later edit
  never changes them, and if a request sends them they are dropped
  silently. They are emptied only when the call result is cleared. Each
  save adds an `update_followup` row to the **Audit Log** tab with the
  editor's email and the fields that changed, never their values.
- **`logAgainstFollowup`** is what the patient page's **Log against
  existing** button sends. `contact` holds only call details:
  `contact_successful` (required), `contact_attempted_date` (today if
  left out), `contact_method`, the yes/no checks, `action_needed` and
  `notes_free_text`. If the planned row has no call on it yet, the call is
  written onto that row and the answer says `mode: "updated"`. If someone
  logged a call on that row in the meantime, nothing on it is overwritten:
  a new row is added for the same check-in, like `addFollowup`, and the
  answer says `mode: "added"`. Notes are added under any notes already on
  the row, not written over them.

### The `followup` fields

- **Required:** `patient_id` (must already be on the Patients tab),
  `scheduled_date` (`YYYY-MM-DD`), `followup_type` (one of `week_2`,
  `week_6`, `month_3`, `month_6`, `year_1`, `ad_hoc`).
- **To log a call:** `contact_successful` (`yes`, `no` or `partial`) together
  with `contact_attempted_date` (`YYYY-MM-DD`). `contact_method` is one of
  `phone`, `sms`, `home_visit`, `clinic_visit`, `next_of_kin`.
- **Optional:** `socket_fit_ok`, `device_in_use`, `pain_reported`,
  `skin_damage_reported` (`yes`, `no` or `unknown`), `action_needed`
  (`none`, `book_fitting_adjustment`, `book_repair`, `home_visit`,
  `escalate_clinical`) and `notes_free_text`.
- **Filled by the server, never by the caller:** `followup_id`,
  `completed_at` and `completed_by`. If a request sends them, they are
  thrown away. They are only filled when a call was logged
  (`contact_successful` is set); `completed_by` is the signed-in staff
  member's email.

Each saved follow-up also adds a `create_followup` row to the **Audit Log**
tab.

## First-time setup

1. Open https://script.google.com and check the avatar at the top right is
   blossworkflows@gmail.com. Switch account if it isn't.
2. Click **New project**.
3. Click **Untitled project** at the top left and rename it to
   `Amputee Rehab Tracker Backend`.
4. In the editor's `Code.gs` file, select everything and delete it.
5. Open `backend/Code.gs` in this repo on GitHub, click the **Copy raw file**
   button (two overlapping squares, top right of the code), and paste it into
   the editor's `Code.gs`.
6. Press **Ctrl+S** (Mac: **Cmd+S**) to save.
7. Click the gear icon (**Project Settings**) in the left sidebar and tick
   **Show "appsscript.json" manifest file in editor**. Go back to the editor
   (the `< >` icon), open `appsscript.json`, select everything, and replace it
   with the contents of `backend/appsscript.json` from this repo. Save.
   This file sets the time zone, limits the script to the two permissions it
   needs (Sheets, and reading your own email address), and records the
   web app settings.
8. In the function menu next to **Debug**, choose `testAddPatient`, then click
   **Run**.
9. The first run asks for permission. Click **Review permissions**, choose
   blossworkflows@gmail.com, click **Advanced**, then
   **Go to Amputee Rehab Tracker Backend (unsafe)**, then **Allow**. Google
   shows "unsafe" for every script that hasn't been through its app review;
   this is your own script. The permission list should show three things:
   Google Sheets, your email address, and "Connect to an external service"
   (used to ask Google to check sign-in tokens). Tick every box. If it asks
   for Google Drive, step 7 didn't save.
10. The **Execution log** at the bottom should show
    `{"ok":true,"patient_id":"..."}`.
11. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**. The **Patients** tab
    has a new row for "TEST Fake Patient" and the **Audit Log** tab has a
    matching `create_patient` row with the same patient_id (rows written
    before v13 say `create`).
12. In the function menu, choose `setupStaffTab` and click **Run**. It creates
    the **Staff** tab and adds the owner as an active admin. Then follow
    "Turning on sign-in" below from Part A.

## Deploying as a web app (first time)

1. In the Apps Script editor, click **Deploy** (top right) then
   **New deployment**.
2. Click the gear icon next to **Select type** and choose **Web app**.
3. Description: `v1 add patient`.
4. **Execute as:** Me (blossworkflows@gmail.com).
5. **Who has access:** Anyone.
6. Click **Deploy**, then copy the **Web app URL**.
7. Put the URL in the "Web app URL" section above (or send it in the task
   thread so Claude adds it).

## Redeploying after a code change

Use this so the URL stays the same. Making a _new_ deployment gives a new URL
and the old one keeps running the old code.

1. Paste the updated `backend/Code.gs` (and `backend/appsscript.json`, if it
   changed) into the editor and save.
2. Run `testGetDashboardData` once (it only reads, so it adds no rows). If the
   change needs new permissions, Google asks again. If `appsscript.json`
   changed, Google may ask again even when the list of permissions is the
   same; tick every box.
3. Click **Deploy** then **Manage deployments**.
4. Select the `v1 add patient` deployment and click the pencil (**Edit**).
5. Under **Version**, choose **New version**, then click **Deploy**.

Saving in the editor is not enough. Until step 5, the web app URL keeps
running the old version.

If your browser is signed in to more than one Google account, Apps Script
pages can open in the wrong account (the address shows `/u/1/` or `/u/2/`)
and fail. Do these steps in a private window instead: press
**Ctrl+Shift+N** (Edge calls it InPrivate, Chrome calls it Incognito) and
sign in there as blossworkflows@gmail.com only.

## Turning on sign-in (Weekend 7 lock-down, closes issue #3)

Do the parts in order. The order is what keeps you from locking yourself
out: your Staff row is added and checked (Part C) before the new code goes
live (Part D).

Between merging the pull request (Part B) and redeploying (Part D), the
dashboard page shows an error, because the new page talks to the old
backend. That is expected and writes nothing to the Sheet.

### Part A: create the Google sign-in client ID (Google Cloud)

1. In Chrome, open https://console.cloud.google.com and check the avatar at
   the top right is blossworkflows@gmail.com. Switch account if it isn't. If
   Google asks you to accept the Google Cloud terms, reading and accepting
   them is your step.
2. Click the project picker at the top left (next to the Google Cloud logo),
   then **New project**. Project name: `Amputee Rehab Tracker`. Location:
   **No organization**. Click **Create**, wait for the notification, then
   click **Select project**.
3. Open https://console.cloud.google.com/auth/overview (this is the
   **Google Auth Platform** page) and click **Get started**.
4. **App information:** App name `Amputee Rehab Tracker`, User support email
   blossworkflows@gmail.com. Click **Next**.
5. **Audience:** choose **External**. Click **Next**.
6. **Contact information:** blossworkflows@gmail.com. Click **Next**.
7. **Finish:** read Google's API Services User Data Policy and tick the box if
   you agree (this one is yours to tick). Click **Continue**, then **Create**.
8. In the left menu click **Clients**, then **Create client**.
9. **Application type:** Web application. **Name:** `Dashboard on GitHub Pages`.
10. Under **Authorized JavaScript origins** click **Add URI** and type exactly
    `https://bbabalwa-tech.github.io` (no slash at the end, no
    `/amputee-rehab-tracker`). Leave **Authorized redirect URIs** empty.
11. Click **Create**. A box shows the **Client ID** (it ends in
    `.apps.googleusercontent.com`) and a client secret. Copy the Client ID
    only. The tracker never uses the client secret, so don't paste it
    anywhere; close the box.
12. Leave **Audience** on **Testing**. Because the tracker only asks Google
    for a name and email address, any Google account can press the sign-in
    button without being added as a test user. The Staff tab decides who
    actually gets in.
13. Send the Client ID in the task thread. Claude puts it in `shared.js` and
    `backend/Code.gs` (both files need the same value). Google can take from
    5 minutes to a few hours before a new origin works.

The Demo Clinic client ID, created on 18 December 2026, is
`237809060652-4spqkft3rmqr1raftalebbo6ktlpeap8.apps.googleusercontent.com`.

### Part B: merge the pull request

1. Review the pull request on GitHub and wait for the **tests** and **lint**
   checks to go green.
2. Click **Merge pull request**. GitHub Pages updates the dashboard page within
   a few minutes.

### Part C: update the Apps Script project and add yourself to Staff

1. Open https://script.google.com, check the avatar is
   blossworkflows@gmail.com, and open **Amputee Rehab Tracker Backend**.
2. On GitHub, open `backend/Code.gs` on the `main` branch, click
   **Copy raw file**, then in the editor's `Code.gs` press **Ctrl+A**,
   **Ctrl+V** and **Ctrl+S**.
3. Do the same for `backend/appsscript.json` into the editor's
   `appsscript.json` (it gained one permission line). Save.
4. Near the top of the editor's `Code.gs`, check `GOOGLE_CLIENT_ID` starts
   with `237809060652-` and is not `""`. If it is empty, stop: you pasted an
   old copy of `Code.gs`.
5. In the function menu, choose `setupStaffTab` and click **Run**.
6. Google asks for permission again, because of the new "Connect to an
   external service" permission. Click **Review permissions**, choose
   blossworkflows@gmail.com, click **Advanced**, then
   **Go to Amputee Rehab Tracker Backend (unsafe)**. Tick **Select all** so
   every permission is ticked, then click **Continue**.
7. The **Execution log** shows `"ok": true` and
   `"message": "Owner added to the Staff tab as an active admin."`
8. Open the Sheet **Amputee Rehab Tracker - Demo Clinic** and click the new
   **Staff** tab. Row 2 reads: blossworkflows@gmail.com, Babalwa Bam, admin,
   yes, today's date and time, blossworkflows@gmail.com.
9. Back in the editor, choose `testStaffAccess` and click **Run**. The log
   shows `"ok": true`, `"via": "staff_tab"` and `"client_id_set": true`. If
   any of these is different, stop and send the log in the task thread.

### Part D: redeploy (this is the moment the lock-down goes live)

1. Click **Deploy**, then **Manage deployments**.
2. Select the `v1 add patient` deployment and click the pencil (**Edit**).
3. Under **Version**, choose **New version**. In **Description**, type
   `v3 sign-in and staff list`. Click **Deploy**.
4. Check the URL shown is the same one as in "Web app URL" above.

### Part E: check it works

Do all five. Check 4 needs a second Google account that is not on the
Staff tab.

1. **The URL alone shows nothing.** Paste the web app URL into Chrome's address
   bar and press **Enter**. You see `"ok":false` and `"code":"use_post"`, and
   no patient names.
2. **A page on another website can still talk to the web app (CORS).** On
   GitHub, open `backend/browser-fetch-test.html`, click **Download raw file**,
   then open the downloaded file in Chrome and click **Send test request**.
   You see **PASS** in green and an answer with `"code": "auth_required"`.
3. **You can sign in.** Open
   https://bbabalwa-tech.github.io/amputee-rehab-tracker/ and press
   **Ctrl+Shift+R** so Chrome doesn't use an old copy. Click
   **Sign in with Google**, choose blossworkflows@gmail.com. The tiles and
   table appear, and the header says "Signed in as blossworkflows@gmail.com".
4. **Someone not on the list is refused.** Click **Sign out**, then sign in
   with a Google account that is not on the Staff tab. The page says that
   account "cannot use this tracker: it is not on the Staff list". The
   **Audit Log** tab has a new row with that email and action `denied`.
5. **Your phone.** Open the dashboard on your phone and sign in once.

### If something goes wrong

The Staff tab can't lock the owner out: `OWNER_EMAIL` in `Code.gs` always
lets blossworkflows@gmail.com in, even if the Staff tab is missing or your
row says `no`. If you still can't get in, the usual causes are: the client ID
in `shared.js` and `Code.gs` don't match, Google hasn't switched on the new
origin yet (wait an hour and try again), or you chose a different Google
account in the sign-in box.

To undo the deployment while it is being fixed:

1. In the Apps Script editor, click **Deploy**, then **Manage deployments**.
2. Select the `v1 add patient` deployment and click the pencil (**Edit**).
3. Under **Version**, choose the previous version (`v2 dashboard endpoint`)
   and click **Deploy**.

This turns the old version back on, which has no sign-in, so it is a stopgap
only: the URL is open again until the fix is redeployed. Send what you saw in
the task thread.

## Adding the Recently due tile (Session 7)

This change adds a `recently_due` number to the backend's answer and a fifth
tile to the dashboard page. Nothing in the Sheet changes, and
`appsscript.json` is unchanged, so Google does not ask for new permissions.

Between merging (step 1) and redeploying (step 7), the new tile says
**No data**, because the page is new but the backend is still the old
version. The other four tiles keep working.

1. On GitHub, wait for the **tests** and **lint** checks on the pull request
   to go green, then click **Merge pull request**.
2. Press **Ctrl+Shift+N** to open a private window (Edge: InPrivate, Chrome:
   Incognito). This avoids the wrong-account problem described in
   "Redeploying after a code change".
3. In that window, open https://script.google.com, sign in as
   blossworkflows@gmail.com, and open **Amputee Rehab Tracker Backend**.
4. In another tab of the same window, open `backend/Code.gs` on the `main`
   branch on GitHub and click **Copy raw file**. In the editor's `Code.gs`,
   press **Ctrl+A**, **Ctrl+V**, then **Ctrl+S**.
5. Press **Ctrl+F** in the editor and search for
   `RECENTLY_DUE_LOOKBACK_DAYS`. It should be found. If not, you pasted an
   old copy: repeat step 4.
6. In the function menu, choose `testGetDashboardData` and click **Run**. The
   **Execution log** shows `"recently_due": 1` (see "Expected numbers"
   below for other dates).
7. Click **Deploy**, then **Manage deployments**. Select the
   `v1 add patient` deployment, click the pencil (**Edit**), choose
   **New version**, type `v4 recently due tile` as the description, and
   click **Deploy**. Check the URL shown is the same as in "Web app URL"
   above.
8. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/, press
   **Ctrl+Shift+R**, and sign in. You see five tiles, with **Recently due**
   between **Due in next 7 days** and **More than 7 days late**.
9. Make the window narrow and wide to check the layout: one tile per row on
   a phone, then 2 + 2 + 1, then 3 + 2, and all five in one row from 1024
   pixels wide. Then open the page on your phone and sign in once.

### Expected numbers for the Demo Clinic data

The numbers move with the date. If nobody has changed the Followups tab,
the tiles read, left to right:

| Dates (2026) | Active | Due in next 7 days | Recently due | More than 7 days late | Success rate | Table rows |
| ------------ | ------ | ------------------ | ------------ | --------------------- | ------------ | ---------- |
| 18 to 21 Dec | 11     | 1                  | 1            | 6 (6 critical)        | 100%         | 7          |
| 22 to 23 Dec | 11     | 0                  | 1            | 7 (6 critical)        | 100%         | 8          |
| 24 to 28 Dec | 11     | 0                  | 1            | 7 (6 critical)        | No data      | 8          |

On 18 to 21 Dec the recently due follow-up is DEMO Themba Nkosi's week 2
call, scheduled 14 Dec. On 22 Dec it becomes more than 7 days late and its
badge changes from **Recently due** to **Overdue**, and DEMO Grace Adams's
week 6 call (scheduled 21 Dec) becomes recently due.

Table rows are the "More than 7 days late" number plus the "Recently due"
number, because the table lists both (since the "recently due rows" pull
request). Before that change the table listed only the first.

### If something goes wrong

Go back to the previous version: **Deploy**, **Manage deployments**, the
pencil, choose `v3 sign-in and staff list` under **Version**, click
**Deploy**. Sign-in stays on in that version. The Recently due tile then
says **No data** until the fix is redeployed.

## Session 8: interactive dashboard, follow-ups and real dates

This change does three things:

- adds the `addFollowup` action, which the new **Called ✓** and
  **Attempted** buttons on the dashboard use
- gives the dashboard search, a practitioner filter and a list behind each
  tile
- saves dates in the Sheet as real dates instead of text, and adds two
  functions that convert the dates already there

`appsscript.json` changed: it now switches on the **Google Sheets API**
advanced service, which `addFollowup` needs to add a row inside the
Followups Table (see the pull request for why). The permissions are the same
three as before.

Between merging (step 1) and redeploying (step 13), the dashboard still
loads, but the tile lists say "This list appears once the updated web app is
deployed" and the **Called ✓** and **Attempted** buttons answer
"Not saved: ... Unknown action". Nothing is written in that time.

1. On GitHub, wait for the **tests** and **lint** checks on the pull request
   to go green, then click **Merge pull request**.
2. Press **Ctrl+Shift+N** to open a private window (Edge: InPrivate, Chrome:
   Incognito), open https://script.google.com, sign in as
   blossworkflows@gmail.com, and open **Amputee Rehab Tracker Backend**.
3. In another tab of the same window, open `backend/Code.gs` on the `main`
   branch on GitHub and click **Copy raw file**. In the editor's `Code.gs`,
   press **Ctrl+A**, **Ctrl+V**, then **Ctrl+S**.
4. Do the same for `appsscript.json`: open `backend/appsscript.json` on
   GitHub, **Copy raw file**, then in the editor open `appsscript.json`,
   press **Ctrl+A**, **Ctrl+V**, **Ctrl+S**. (If the file is not in the
   editor's file list, turn on **Show "appsscript.json" manifest file in
   editor** under the gear icon, **Project Settings**.)
5. Check it took: in the left sidebar, under **Services**, you now see
   **Sheets**. If not, click the **+** next to **Services**, choose
   **Google Sheets API**, keep version **v4** and identifier `Sheets`, and
   click **Add**.
6. In the function menu, choose `testGetDashboardData` and click **Run**. If
   Google asks for permission, allow it as in "First-time setup" step 9.
   The **Execution log** shows `"ok": true`.
7. Run the date migration: follow "Run the date migration once after this
   deploy" below, then come back here.
8. In the function menu, choose `testAddFollowup` and click **Run**. The
   **Execution log** shows `{"ok":true,"followup_id":"...","contact_logged":true}`
   and no red `Error` line under it.
9. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**, tab **Followups**.
   The last row of the Table (inside the coloured Table area, not below it)
   is the new `ad_hoc` follow-up for the TEST patient, with today's date in
   `scheduled_date` and `contact_attempted_date`, `yes`, `phone`, and your
   email in `completed_by`.
10. On the **Audit Log** tab, the last row is `create_followup` with the
    same patient_id.
11. If step 8 says the Sheets API service is off, repeat step 5. If it says
    anything else, stop here and send the message in the task thread.
12. Click **Deploy**, then **Manage deployments**. Select the
    `v1 add patient` deployment, click the pencil (**Edit**), choose
    **New version**, type `v5 interactive dashboard and follow-ups` as the
    description, and click **Deploy**. Check the URL shown is the same as in
    "Web app URL" above.
13. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/, press
    **Ctrl+Shift+R**, and sign in. Then check the dashboard as described in
    "Checking the interactive dashboard" below.

### Run the date migration once after this deploy

Until now the backend saved dates as text (for example `'2025-07-24`), so
the Sheet could not sort them as dates, show them as dd/mm/yyyy, or check
them with a date rule. New rows are now saved as real dates. These two
functions convert the rows that are already there. They only change cells
that hold a date written as text; anything else is left alone and listed.

**It is safe to run them again.** A cell that already holds a real date is
skipped, so a second run reports `changed: 0`.

1. In the Apps Script editor for **Amputee Rehab Tracker Backend**, choose
   `migrateTextDatesToRealDates` in the function menu and click **Run**.
2. In the **Execution log**, read the line that starts `Patients: changed`.
   It says how many cells were changed, skipped (already dates), blank and
   unreadable. With the Demo Clinic data, about 90 cells change. The
   result below it should say `"ok": true` and `"unreadable": []`.
3. Choose `migrateFollowupDatesToRealDates` and click **Run**. The log line
   starts `Followups: changed`. With the Demo Clinic data, the
   `completed_at` values change; `scheduled_date` and
   `contact_attempted_date` were already real dates, so they are skipped.
4. The Followups result lists `"kept_table_format": ["scheduled_date"]`.
   That column is part of the Followups Table and has its own Date column
   type, and Google Sheets does not let a script change its display format,
   so the migration leaves it alone. Its values are still checked. To show
   it as dd/mm/yyyy, in the Sheet click the arrow on the `scheduled_date`
   column header, choose **Edit column type**, and pick the date format you
   want. `format_problems` should be `[]`. If it is not, it names a column
   whose display format could not be set; the values in that column are
   still converted and saved.
5. If `unreadable` is not empty, each entry gives the row, column and value
   that could not be read as a date (for example a typo such as
   `2025-13-01`). Fix those cells by hand in the Sheet, then run the
   function again.
6. Run both functions once more. Both should report `changed: 0`. That
   proves every date was converted.
7. Added in Session 10: choose `migrateAuditLogTimestamps` and click
   **Run**. It does the same for the **Audit Log** tab's `timestamp`
   column, whose older rows (written before Session 8) still hold the time
   as text such as `2026-12-17T18:22:40.482Z`. The log line starts
   `Audit Log: changed`. With the Demo Clinic data, 14 cells change (the
   rows from 17 Dec 20:22 to 18 Dec 03:45). Run it once more: it reports
   `changed: 0`. Each moment stays exactly the same; only the cell type
   changes, so the log sorts and filters by time.
8. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**. On the
   **Patients** tab, `date_of_birth`, `amputation_date`, `assessment_date`,
   `fitting_date` and `consent_signed_date` show as dd/mm/yyyy (for example
   `24/07/2025`), and `created_at` and `updated_at` show the date and time.
   The dd/mm/yyyy order comes from the Sheet's **United Kingdom** locale
   under **File**, **Settings**. Double-click one of the cells: a calendar
   pops up, which shows it is a real date.

### Fixing a migration run that showed "You can't set the number format of cells in a typed column"

The first version of `migrateFollowupDatesToRealDates` (in the Session 8
pull request) tried to set dd/mm/yyyy on the Followups Table's
`scheduled_date` column. Google Sheets refuses that for a column with its
own type, but only when the run ends, and the refusal throws away every
change the run made. So the log said `changed 23`, then showed this error,
and nothing on Followups actually changed. Nothing was damaged either.
The Patients migration was not affected.

After the fix is merged:

1. Press **Ctrl+Shift+N** to open a private window, open
   https://script.google.com, sign in as blossworkflows@gmail.com, and open
   **Amputee Rehab Tracker Backend**.
2. In another tab of the same window, open `backend/Code.gs` on the `main`
   branch on GitHub and click **Copy raw file**. In the editor's `Code.gs`,
   press **Ctrl+A**, **Ctrl+V**, then **Ctrl+S**. (`appsscript.json` did
   not change.)
3. Choose `migrateFollowupDatesToRealDates` and click **Run**. The log line
   says `Followups: changed 23 cells, skipped 54 ...` and ends with
   `Kept the Table's own date format on: scheduled_date.` There is no red
   `Error` line.
4. Run `migrateFollowupDatesToRealDates` again. It says `changed 0`, which
   proves the 23 changes were saved this time.
5. Run `migrateTextDatesToRealDates` once. It says `changed 0` (Patients
   was already done).
6. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**, tab
   **Followups**. The `completed_at` column shows dates with times, like
   `24/07/2025 09:00:00`, not text like `2025-07-24T07:00:00.000Z`.
7. Carry on from step 8 of "Session 8" above (`testAddFollowup`, then the
   redeploy as `v5 interactive dashboard and follow-ups`).

### If testAddFollowup says "No grid with id: 0"

The version merged in pull request 10 asked the Sheets API to add the row
to the Followups Table without naming the Followups tab. The API then
assumed tab id 0, which this Sheet does not have, and refused the request.
Nothing was written: no Followups row and no Audit Log row. The date
migration is not affected.

After the fix is merged:

1. In the private window, open **Amputee Rehab Tracker Backend**.
2. Open `backend/Code.gs` on the `main` branch on GitHub, click
   **Copy raw file**, and in the editor's `Code.gs` press **Ctrl+A**,
   **Ctrl+V**, **Ctrl+S**.
3. Choose `testAddFollowup` and click **Run**. The **Execution log** shows
   `{"ok":true,"followup_id":"...","contact_logged":true}` and no red
   `Error` line.
4. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**, tab
   **Followups**. The last row of the Table (row 32 today) is the new
   `ad_hoc` follow-up, inside the Table
   (it has the Table's banding), with today's date in `scheduled_date` and
   `contact_attempted_date`, and the date and time in `completed_at`.
5. On the **Audit Log** tab, the last row is `create_followup` with the
   same patient_id.
6. Carry on from step 12 of "Session 8" above (redeploy as
   `v5 interactive dashboard and follow-ups`).

### Checking the interactive dashboard

1. **Tiles:** on 18 to 21 Dec 2026 they read 12 active, 1 due in the next 7
   days, 1 recently due, 6 more than 7 days late, 100% success rate. (Active
   is 12 because the TEST row added on 18 Dec counts as active.)
2. **Drill-down:** click **Due in next 7 days**. A panel opens under the
   tiles listing DEMO Grace Adams (week 6, due 21 Dec). Click **Recently
   due**: the panel swaps to DEMO Themba Nkosi. Click **Recently due**
   again: the panel closes. Click the success rate tile: the panel explains
   the rate and how many calls it is based on.
3. **Search:** type `ayanda` in **Search patients...**. Only DEMO Ayanda
   Mthembu's row stays. Try part of a phone number, such as `0790`.
4. **Filter:** choose **DEMO Practitioner A** in the practitioner list. Only
   their patients stay. Search and filter work together. Clear both.
5. **Keyboard:** press **Tab** from the top of the page. Every tile, the
   search box, the filter and each row's buttons get a yellow focus outline.
   **Enter** or **Space** on a tile opens its panel.
6. **Attempted:** on DEMO Ayanda Mthembu's row, click **Attempted**, then
   **No**. A toast at the bottom says the call was saved and the row stays.
7. **Called:** on the same row, click **Called ✓**. The button shows a
   spinner, a toast says "Saved: DEMO Ayanda Mthembu was reached.", the row
   fades out, and a few seconds later the numbers refresh (more than 7 days
   late goes from 6 to 5).
8. **Sheet:** the **Followups** tab has two new rows in the Table for that
   patient (`no`, then `yes`), and the **Audit Log** has two
   `create_followup` rows.
9. **Phone:** open the page on your phone, sign in, and repeat steps 2 and 3.

Steps 6 to 8 change the demo data: DEMO Ayanda Mthembu's week 6 follow-up
now counts as done. That is fine for demo data. To undo it, delete those two
rows from the Followups Table (not the Audit Log rows).

### If something goes wrong

Go back to the previous version: **Deploy**, **Manage deployments**, the
pencil, choose `v4 recently due tile` under **Version**, click **Deploy**.
The dates that were converted stay as real dates, and the old version reads
them correctly, because the dashboard has accepted real date cells since
Session 5.

## Recently due rows in the table

This change is in the dashboard page only (`app.js`, `index.html`,
`style.css`). The web app already sends the recently due list, so there is
nothing to paste into Apps Script and nothing to redeploy. GitHub Pages
publishes the page a minute or two after the pull request is merged.

### Checking it

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a private
   window, press **Ctrl+Shift+R**, and sign in.
2. The tiles are the same as before. The table now has one more row than
   the "More than 7 days late" tile: on 18 to 21 Dec 2026, 7 rows.
3. The last row is DEMO Themba Nkosi, Week 2, scheduled 14 Dec 2026, with an
   amber **Recently due** badge. The column headings now read **Days late**
   and **Status** (they were Days overdue and Tier).
4. Type `themba` in **Search patients...**. Only his row stays.
5. Clear the search. Press **Attempted** on Themba's row. "Did you reach
   them?" appears with Yes, No and Partial. Press **Cancel**: the two
   buttons come back and nothing is saved.
6. Optional, saves a row: press **Attempted**, then **No**. The row stays
   and a message confirms the save. This adds a Followups row and an Audit
   Log row, and the success rate tile drops below 100% because a call that
   did not reach him now counts. Pressing **Called ✓** instead closes his
   follow-up: the row fades out and the Recently due tile drops from 1 to 0.
7. Open the page on your phone: Themba's row shows the amber badge too.

## Due soon rows in the table

This change is in the dashboard page only (`app.js`, `index.html`,
`style.css`). The web app already sends the due soon list (it fills the
"Due in next 7 days" tile's panel), so there is nothing to paste into Apps
Script and nothing to redeploy. GitHub Pages publishes the page a minute or
two after the pull request is merged.

The table now lists follow-ups due in the next 7 days below the late ones,
with a blue **Due soon** badge and the same **Called ✓** and **Attempted**
buttons, so a call can be logged on or before its date. A **Yes** closes the
follow-up, so it never becomes late. The **Days late** column is now
**When**, and reads in words: "12 days late", "Due today", "Due in 3 days".

### Checking it

Numbers below are for the Demo Clinic Sheet as it was on 18 Dec 2026, after
the calls logged that day.

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a private
   window, press **Ctrl+Shift+R**, and sign in.
2. The tiles are the same as before. The table has 6 rows: the 4 late ones,
   then DEMO Themba Nkosi (amber **Recently due**, "4 days late" on 18 Dec),
   then DEMO Grace Adams, Week 6, scheduled 21 Dec 2026, with a blue
   **Due soon** badge and "Due in 3 days" (on 21 Dec it reads "Due today").
3. From 22 Dec, Grace's row turns amber **Recently due** ("1 day late") and
   Themba's turns red **Overdue**. The table still has 6 rows.
4. Optional, saves a row: press **Called ✓** on Grace's row. The row fades
   out, the "Due in next 7 days" tile drops from 1 to 0, and the success
   rate counts one more call that reached the patient.

## Session 9: the patient record page

This change has two parts: a new page (`patient.html`, `patient.js`, a new
shared file `shared.js`, and changes to `index.html`, `app.js` and
`style.css`), which GitHub Pages publishes a minute or two after the merge,
and two new backend actions (`getPatient` and `updatePatient`) in
`Code.gs`. **The page does not work until the backend is redeployed**,
because the live web app does not know the two new actions yet and refuses
them with "Unknown action".

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only.
2. Open the Apps Script project **Amputee Rehab Tracker Backend**.
3. Open `Code.gs`, select everything (**Ctrl+A**), delete it, paste the new
   `backend/Code.gs` from the `main` branch on GitHub, and save
   (**Ctrl+S**).
4. Run `testGetDashboardData` once from the function menu at the top. It only
   reads. Check the log shows `ok: true`.
5. Click **Deploy**, then **Manage deployments**, select the deployment, and
   click the pencil (**Edit**).
6. Under **Version**, choose **New version**, type the description
   `v6 patient record page`, and click **Deploy**. The web app URL stays the
   same.

### Checking it

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a private
   window, press **Ctrl+Shift+R**, and sign in.
2. Every patient name in the **Patients needing contact** table, and in a
   tile's **Show who** list, is now a link. Click one. The patient record
   page opens without asking you to sign in again, with the name at the
   top, a status badge, their phone numbers, every detail from the
   Patients tab, and their follow-ups, newest first.
3. Press **Edit** next to **Nearest clinic**, type a new value, and press
   **Enter** (or **Save**). A message at the bottom says it was saved. Press
   **Ctrl+Shift+R**: the new value is still there. In the Sheet, that row's
   `updated_at` has changed and the **Audit Log** tab has an
   `update_patient` row naming `nearest_clinic`.
4. Press **Edit** next to **Date of birth**, type `31/02/1990` and press
   **Enter**. It is refused before anything is sent. **Pick date** opens a
   calendar instead.
5. In **Add a follow-up**, leave today's date, choose **Ad hoc**, and press
   **Add follow-up**. It appears in the history (at the top if it is the
   newest date) with a short yellow glow, and the Followups Table has a new
   row.
6. The **Audit Log** tab has a `view_patient` row for each time a record was
   opened.

### If something goes wrong

- **"Unknown action" on the patient page:** the redeploy in step 6 did not
  go through. Check **Manage deployments** shows a version called
  `v6 patient record page`.
- **The patient page asks you to sign in although you just did on the
  dashboard:** the browser blocks storage for the site (for example a
  strict privacy setting). Sign in again on the patient page; it still
  works, it just asks once per page.

## Session 10: daily scheduling, the Critical label and Audit Log cleanup

This change has three parts:

- a daily job, `scheduleFollowups`, that adds each active patient's five
  standard follow-ups (week 2, week 6, month 3, month 6, year 1) from their
  `fitting_date`, so a new patient's follow-ups reach the dashboard by the
  next morning
- the label for follow-ups more than 21 days late is now **critical**
  everywhere: the overdue tile says "4 critical" (the number is live), and
  the table badge says **Critical**, each with a small **i** that explains
  what critical means
- the Audit Log's older text timestamps get converted to real dates, and a
  No answer or Partly call is no longer written as a "completed contact"

`appsscript.json` changed: it asks for one new permission,
`script.scriptapp`, which lets the project install its own daily trigger.
Google shows it as **Allow this application to run when you are not
present**.

### Deploy order: backend first, then merge

The page and the backend now use new names (`critical_count`,
`critical_patients`, tier `critical`). GitHub Pages publishes the page a
minute or two after the merge, so **redeploy the backend before you merge**,
copying the files from the pull request's branch. If the two are out of
step for a while, the dashboard still loads, but:

- new backend, old page (between the redeploy and the merge): the overdue
  tile shows the old label with "undefined" in front of it, and critical rows show the red
  **Overdue** badge
- old backend, new page (if you merge first): the critical note on the
  tile is empty and critical rows show the red **Overdue** badge, with no
  **i**

Nothing is written wrongly in either case; it only looks wrong until both
are updated.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. In another tab of the same window, open the pull request on GitHub,
   click **Files changed**, find `backend/Code.gs`, click the three dots
   (**...**) on its header, choose **View file**, then **Copy raw file**.
   In the editor's `Code.gs`, press **Ctrl+A**, **Ctrl+V**, then
   **Ctrl+S**.
3. Do the same for `backend/appsscript.json` into the editor's
   `appsscript.json`.
4. Run `testGetDashboardData` from the function menu. Google asks for the
   new permission: click **Review permissions**, choose
   blossworkflows@gmail.com, tick every box, and click **Allow**. The log
   shows `"ok": true` and `"critical_count"`.
5. Run `migrateAuditLogTimestamps` (see step 7 of "Run the date migration
   once after this deploy" above). Expect `changed: 14`, then `changed: 0`
   on a second run.
6. Follow "Installing the daily scheduling trigger" below.
7. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v7 daily scheduling and critical`, and click **Deploy**. The URL stays
   the same.
8. Back on GitHub, when the **tests** and **lint** checks are green, click
   **Merge pull request**.
9. Wait two minutes, then check the page as in "Checking it" below.

### Installing the daily scheduling trigger

1. First, on the **Patients** tab of the Sheet, set `status` to `inactive`
   for the three TEST rows (two **TEST Fake Patient** rows and **TEST Web
   Patient**), so they get no follow-ups.
2. In the Apps Script editor, choose `scheduleFollowups` in the function
   menu and click **Run**. This first run catches up the patients already on
   the Patients tab. The log ends with a line like `scheduleFollowups (Demo
Clinic): scheduled 17 new follow-ups for 8 patients, skipped 3 patients (3
inactive), left out 3 follow-ups more than 30 days past due`. The numbers
   come from the Sheet as it was on 18 Dec, so yours may differ a little.
3. Run `scheduleFollowups` once more. It now says `scheduled 0 new
follow-ups for 0 patients`, and still counts the same left-out follow-ups.
   That proves it never adds a follow-up twice.
4. Choose `installDailyScheduleTrigger` and click **Run**. The log says
   `Installed: scheduleFollowups runs every day between 6:00 and 7:00
(Africa/Johannesburg).`
5. Click the clock icon (**Triggers**) in the left sidebar. There is one
   trigger: function `scheduleFollowups`, event **Time-based**, **Day
   timer**, **6am to 7am**.

Good to know:

- Google picks the exact minute inside that hour, so the run can happen
  any time from 06:00 to 07:00.
- The trigger runs whatever code is **saved** in the editor, not the
  deployed version. Save only finished code in the editor.
- If a run fails, Google emails blossworkflows@gmail.com (by default once
  a day). Each successful run writes one `schedule_run` row to the Audit
  Log, so a missing row on a morning means it did not run.
- To stop it, run `removeDailyScheduleTrigger`. Running
  `installDailyScheduleTrigger` again is safe: it replaces the old trigger
  instead of adding a second one.
- A patient is scheduled from their `fitting_date`. Changing the
  `fitting_date` later does not move follow-ups that already exist; fix
  those rows by hand.
- A follow-up whose date is more than 30 days before today is never added,
  on any run. So a patient added with a `fitting_date` of two months ago
  gets week 6 onwards, not week 2. To add one by hand anyway, use **Add
  follow-up** on their record page.

### Checking it

1. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**, tab
   **Followups**. The new rows are at the bottom of the Table, inside the
   coloured Table area, with a `followup_id`, `patient_id`,
   `scheduled_date` and `followup_type` and nothing else filled in.
2. On the **Audit Log** tab, the newest rows are `schedule_run` rows, and
   the `timestamp` column shows a date and time on every row, including the
   oldest ones.
3. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a private
   window, press **Ctrl+Shift+R**, and sign in. The **More than 7 days
   late** tile says "N critical" (on 18 Dec, after the catch-up run with the
   TEST rows inactive: 10 active, 4 late, 2 critical). The old label is gone from the page.
4. Point at the **i** in the tile's top right corner: the explanation
   appears. Move the mouse onto the explanation: it stays. Press **Tab**
   until the **i** is outlined: it appears; press **Escape**: it goes.
5. In the table, critical rows have a dark red **Critical** badge with the
   same **i** beside it.
6. Log a call as **No answer** on any row. On the **Audit Log** tab, the
   new `create_followup` row ends with `logged as an attempted contact, no
answer`.

### If something goes wrong

- **The tile says "undefined" followed by the old label:** the backend is on v7 but the
  page has not updated yet. Merge the pull request, wait two minutes, and
  press **Ctrl+Shift+R**.
- **The tile has no critical note and there is no i on the badges:** the
  page is new but the backend is not. Check **Manage deployments** shows
  `v7 daily scheduling and critical`.
- **`installDailyScheduleTrigger` says it needs permission:** the
  `appsscript.json` from step 3 was not saved. Paste it again, save, and
  run step 4 again.

## Session 11.5: patient page fixes from the walkthrough

This change:

- shows **Overdue** (more than 7 days late) and **Critical** (more than 21
  days late) on planned follow-ups on the patient record page, the same
  rule as the dashboard, and **Done** on a planned row whose check-in was
  reached on another row
- asks before adding a follow-up that looks like a duplicate of a planned
  one (same type, within 7 days either side), with **Log against
  existing** and **Add as new**
- shows an amber **No upcoming follow-ups scheduled** banner on an active
  patient with nothing planned from today on
- uses the new Critical explanation everywhere, adds a line under the
  refusal message telling clinic staff to ask their admin, says **Last
  updated** on both pages, and writes "1 patient" instead of "1 patients"
- adds two backend actions, `updateFollowup` and `logAgainstFollowup`
  (see "What this web app accepts" above)

`appsscript.json` did not change, so Google asks for no new permission.

### Deploy order: backend first, then merge

The patient page's **Log against existing** button needs the new backend.
If you merge first, that button fails with "Unknown action" until the
backend is redeployed. Nothing is written wrongly either way.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. In another tab of the same window, open the pull request on GitHub,
   click **Files changed**, find `backend/Code.gs`, click the three dots
   (**...**) on its header, choose **View file**, then **Copy raw file**.
   In the editor's `Code.gs`, press **Ctrl+A**, **Ctrl+V**, then
   **Ctrl+S**.
3. Run `testGetDashboardData` from the function menu. The log shows
   `"ok": true`.
4. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v8 follow-up edits and patient page fixes`, and click **Deploy**. The
   URL stays the same.
5. Back on GitHub, when the **tests** and **lint** checks are green, click
   **Merge pull request**.
6. Wait two minutes, then check the page as below.

### Checking it

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a
   private window, press **Ctrl+Shift+R**, and sign in. The header says
   **Last updated**.
2. Open Johannes van Wyk's record. The amber **No upcoming follow-ups
   scheduled** banner is at the top, with no close button.
3. Open Lindiwe's record. Her un-called planned follow-up shows
   **Overdue** or **Critical** (with the **i**) instead of **Planned**,
   depending on how many days late it is.
4. Open Ayanda's record and use **Add a follow-up** for a Month 3 within 7
   days of the planned Month 3. The prompt "There's already a Planned
   Month 3 on ..." appears. Choose a result, then **Log against
   existing**: the planned row turns into the logged call, and no second
   Month 3 appears.
5. On the **Audit Log** tab of the Sheet **Amputee Rehab Tracker - Demo
   Clinic**, the newest row is `update_followup`, naming the fields that
   changed and no values.
6. In a private window signed in as an account that is not on the
   **Staff** tab, the refusal now has a second line telling clinic staff
   to ask their clinic admin.
7. The next morning, the newest `schedule_run` row on the **Audit Log**
   tab says "1 patient" or "N patients" correctly.

## Session 11.6: find any patient from the Total active patients tile

This change:

- adds `all_active_patients` to the `getDashboard` answer: every patient
  whose status is `active`, A to Z by name, with only `patient_id`,
  `full_name`, `primary_phone` and `assigned_practitioner`. There is no cap.
- makes the **Total active patients** tile a button like the other four.
  It opens the panel under the tiles with that list and a search box that
  finds patients by name, phone or practitioner. Each name opens the
  patient's record.
- writes a `view_dashboard` row to the **Audit Log** tab for every
  dashboard load: the first load, a reload, and the quiet refresh after a
  call is saved. The row says who loaded it, when, and how many active
  patients were listed, never their names or numbers. If the Audit Log
  can't be written, the dashboard shows an error instead of the data.
  Running `testGetDashboardData` in the editor writes no row.

`appsscript.json` did not change, so Google asks for no new permission.

### Deploy order: backend first, then merge

If you merge first, the tile still opens, but the panel says "This list
appears once the updated web app is deployed." until the backend is
redeployed. Nothing is written wrongly either way.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. In another tab of the same window, open the pull request on GitHub and
   click **Files changed**. In the file list on the left, click
   `backend/Code.gs`. Not any file under `backend/tests/`: those are test
   files and must never go into Apps Script. Click the three dots (**...**)
   on the `backend/Code.gs` header, choose **View file**, then click the
   copy icon next to **Raw**. In the editor's `Code.gs`, press **Ctrl+A**,
   **Ctrl+V**, then **Ctrl+S**.
3. Run `testGetDashboardData` from the function menu. The log shows
   `"ok": true` and an `all_active_patients` list.
4. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v9 all active patients list and dashboard audit`, and click **Deploy**. The URL stays the
   same.
5. Back on GitHub, when the **tests** and **lint** checks are green, click
   **Merge pull request**.
6. Wait two minutes, then check the page as below.

### Checking it

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a
   private window, press **Ctrl+Shift+R**, and sign in.
2. The **Total active patients** tile now lifts on hover and says **Show
   who**. Click it. The panel lists every active patient A to Z, and the
   count above the list matches the number on the tile.
3. Type part of a name in the panel's search box (for example `mokoena`).
   The list narrows as you type and says "Showing 1 of N". Try part of a
   phone number with spaces, then a practitioner's name.
4. Click a patient who is not in the **Patients needing contact** table.
   Their record opens.
5. On a phone, the list scrolls inside the panel and each phone number
   opens the dialler.
6. Open the Sheet **Amputee Rehab Tracker - Demo Clinic** and go to the
   **Audit Log** tab. The newest rows are `view_dashboard`, one for each
   time you loaded the page, with your email, **Patients, Followups**, and
   details like "getDashboard (Demo Clinic): loaded the dashboard with 10
   active patients listed". There is no name or phone number in them.
7. Log a call from the dashboard table. Two new rows appear: `create_followup` for
   the call, then `view_dashboard` for the refresh that follows it.

## Session 12.5: clinical observations and who had the contact (v10)

This change:

- adds the five clinical observations (socket fit, device in use, pain,
  skin damage, action needed) to the patient page's **Add a follow-up**
  form, and an **Edit** panel on every follow-up in the history. These are
  page changes and need no deploy.
- changes `updateFollowup` (and `logAgainstFollowup`, which uses it) so an
  edit never changes `completed_by` or `completed_at`. Those two columns
  say who had the contact and observed the signs. They are filled once,
  when a call is first logged on a row, and from then on belong to that
  record. If a request sends them, they are dropped without an error. Who
  made each edit, and when, is the `update_followup` row in the **Audit
  Log**. Only the editable follow-up fields are accepted.

`appsscript.json` did not change, so Google asks for no new permission.

### Deploy order: backend first, then merge

If you merge first, the page works, but an edit made before the deploy
still changes `completed_by` to the editor.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. In another tab of the same window, open the pull request on GitHub and
   click **Files changed**. In the file list on the left, click
   `backend/Code.gs`. Not any file under `backend/tests/`: those are test
   files and must never go into Apps Script. Click the three dots (**...**)
   on the `backend/Code.gs` header, choose **View file**, then click the
   copy icon next to **Raw**. In the editor's `Code.gs`, press **Ctrl+A**,
   **Ctrl+V**, then **Ctrl+S**.
3. Run `testGetDashboardData` from the function menu. The log shows
   `"ok": true`. This only reads, so it proves the pasted code runs.
4. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v10 keep who had the contact on follow-up edits`, and click
   **Deploy**. The URL stays the same.
5. Back on GitHub, when the **tests** and **lint** checks are green, click
   **Merge pull request**.
6. Wait two minutes, then check the page as below.

### Checking it

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a
   private window, press **Ctrl+Shift+R**, and sign in. Open a DEMO
   patient's record.
2. In **Add a follow-up**, choose **Reached**. **Clinical observations
   (optional)** slides in. Switch to **No answer**: it hides and your
   picks are cleared.
3. Press **Edit** under a follow-up that has a call logged. The panel
   starts with "Logged by ... on ...", which you can't edit.
4. Add an observation and press **Save**. In the Sheet's **Followups**
   tab, that row's `completed_by` and `completed_at` have not changed.
5. In the **Audit Log** tab, the newest row is `update_followup` with your
   email and the fields you changed, and no answers.

## Session 13: amputation side and level, and the Devices tab (v11)

This change:

- splits the Patients tab's single `amputation_level` column into three:
  `amputation_side` (Left, Right, Bilateral, Not recorded),
  `amputation_level` and `second_side_level` (the detailed level list).
  For a Bilateral patient, `amputation_level` is the **right** side and
  `second_side_level` the **left** side. The old column is kept, renamed
  `amputation_level_legacy`, with its values untouched. `addPatient` and
  `updatePatient` refuse the old single values (`transtibial`,
  `bilateral`, ...) and the old column.
- adds the **Devices** tab: one row per device (prosthetic leg or arm,
  walker, crutches, wheelchair) per patient, with its status history.
  `addDevice` and `updateDevice` write it. `updateDevice` never changes
  `fitted_by`, `created_by` or `created_at`: like `completed_by` on a
  follow-up, they are the clinical signature of whoever fitted the device.
- `getPatient` now also answers with the patient's `devices` and with
  `staff_emails` (the active staff, for the **Fitted by** dropdown).

Two new editor buttons do the one-off Sheet work: `setupDevicesTab` and
`migratePatientAmputationFields`. Both are safe to run twice.

`appsscript.json` did not change, so Google asks for no new permission.

### What the two new actions accept

| `action`       | Other fields in the body  | Answer when it works                                   |
| -------------- | ------------------------- | ------------------------------------------------------ |
| `addDevice`    | `patient_id` and `device` | `ok: true`, the new `device_id` and the saved `device` |
| `updateDevice` | `device_id` and `changes` | `ok: true`, `changed_fields` and the updated `device`  |

- **`device`** needs `device_type` and `fitted_date` (`YYYY-MM-DD`).
  `status` starts as `Active` and `status_reason` as `Not applicable`.
  `fitted_by` defaults to the signed-in person and must be an active
  email on the Staff tab. Dropdown values must match the Sheet exactly,
  capitals included (for example `Prosthetic leg`, `Modular`).
- **`changes`** may hold `device_type`, `side`, `level`, `construction`,
  `fitted_date`, `status`, `status_reason`, `status_change_date` and
  `notes`. `device_id` and `patient_id` are refused. `fitted_by`,
  `created_by` and `created_at` are dropped without an error.
  `last_updated_by` and `last_updated_at` are set on every save that
  changes something.
- Each saves an Audit Log row (`create_device` or `update_device`) naming
  the device and the fields that changed, never their values.

### Deploy order: backend, then the Sheet, then the page

There are two pull requests. Merge the **backend** one first and the
**patient page** one last. Between the deploy and the migration (steps 4
to 8, a few minutes), an edit to the old Amputation level on the current
patient page is refused, so do these steps in one sitting.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. On GitHub, when the backend pull request's **tests** and **lint** checks
   are green, click **Merge pull request**.
3. In the same private window, open the repo's `backend/Code.gs` on
   GitHub (the **Code** tab, folder `backend`, file `Code.gs`, not anything
   under `backend/tests/`), click the copy icon next to **Raw**. In the
   Apps Script editor click `Code.gs` in the left list, press **Ctrl+A**,
   **Ctrl+V**, then **Ctrl+S**.
4. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v11 amputation split and devices`, and click **Deploy**. The URL stays
   the same.
5. In the editor's function menu choose `setupDevicesTab` and press
   **Run**. The Execution log ends with `"ok": true`,
   `"created_tab": true`, `"created_table": true` and an empty
   `"fitted_by_note"`. If the note is not empty, the tab still works; send
   me the note.
6. In the function menu choose `migratePatientAmputationFields` and press
   **Run**. The log shows `"ok": true`, `"renamed_legacy_column": true`,
   the three `"added_columns"`, `"split": 13` for the Demo Clinic, and a
   `"needs_review"` list of patient_ids.
7. Run `migratePatientAmputationFields` a second time. The log now says
   `"split": 0` and the message "Nothing to split". That proves a re-run
   is harmless.
8. Check the Sheet (next section) before going on.
9. On GitHub, when the patient page pull request's checks are green, click
   **Merge pull request**. Wait two minutes, then check the page.

### Checking the Sheet

1. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**, tab
   **Patients**. Column M is now `amputation_level_legacy` with the old
   values. Columns N, O and P are `amputation_side`, `amputation_level`
   and `second_side_level`, filled for every patient.
2. **DEMO Nomsa Dlamini** (old value `bilateral`) shows `Bilateral`,
   `Not recorded`, `Not recorded`. Every other DEMO patient shows
   `Not recorded` as the side, because the old column never held a side.
3. Click a cell in column N: a dropdown offers the four sides. Type
   `left` (lower case) and press Enter: the Sheet rejects it.
4. Open the new **Devices** tab: a Table named **Devices** with 16
   columns, the header row frozen, dropdowns on the category columns, and
   a date picker on `fitted_date`.
5. The **Audit Log** tab's newest row is `migrate_patients`.

### Checking the page (after the second merge)

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a
   private window, press **Ctrl+Shift+R**, sign in and open **DEMO Nomsa
   Dlamini**.
2. **Amputation and fitting** starts with the summary line "Bilateral:
   Right level not recorded, Left level not recorded", then Side, Level
   (right) and Second side level (left). Set the two levels with **Edit**.
   The summary line updates.
3. Open any other DEMO patient: Side shows Not recorded and there is no
   Second side level. Set the side to Right.
4. In **Devices**, press **Add device**, choose **Prosthetic leg**. Side
   and Level fill in from the patient's amputation. Press **Save device**:
   a coral-edged card shows it with its days in service.
5. Press **Change status**, choose **Replacement needed** and **Socket no
   longer fits**, press **Save**. The card stays, now with a yellow badge,
   because the patient still wears it. In the Sheet's **Devices** tab,
   `fitted_by` and `created_by` are unchanged and `last_updated_by` is your
   email.
6. Add another **Prosthetic leg** for the same side. The new one gets the
   card and the old one moves to **Previous devices**.

### If something goes wrong

- **setupDevicesTab says "This range already holds a table"**: someone
  converted the tab by hand. Run it again: it finds the Table and only
  sets the fitted_by dropdown and widths.
- **migratePatientAmputationFields says it has only some of the new
  columns**: a header was typed by hand. Make row 1 match the message,
  then run it again. It never overwrites a patient whose new columns
  already hold something.
- **The patient page says "Unknown action" when saving a device**: the
  page was merged before the v11 deploy. Do steps 3 and 4 above.

## Session 14: the Insights page (v12)

This change adds two read-only actions for the new Insights page
(`insights.html`), for the clinic coordinator:

- **`getInsights`** answers with the numbers behind every chart: patient
  mix (amputation levels and causes of active patients, and how many have
  no side, level or cause recorded), device inventory (devices in the
  field by type, all devices by status, and why devices left service) and
  three weekly timelines (contact success rate, overdue and critical
  follow-ups, follow-ups scheduled against completed). The answer holds
  **counts only**, never a name or a phone number.
- **`getInsightsDrilldown`** answers with the patients behind one bar or
  point, when a coordinator presses it. This one does hold names and phone
  numbers.

Each writes its own Audit Log row **before** it answers (`view_insights`
or `view_insights_drilldown`), naming who looked, the date range and how
many rows were counted or listed. If the Audit Log can't be written, no
numbers are sent.

`appsscript.json` did not change, so Google asks for no new permission.
Nothing is written to the Patients, Followups or Devices tabs, and there
is no one-off function to run.

### What the two new actions accept

| `action`               | Other fields in the body | Answer when it works                                                              |
| ---------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `getInsights`          | `options` (optional)     | `ok: true`, `date_range`, `patient_mix`, `device_inventory`, `operational_health` |
| `getInsightsDrilldown` | `options` and `segment`  | `ok: true`, `title`, `kind` and the `rows` behind that number                     |

- **`options`** may hold only `preset`, `start_date` and `end_date`. Any
  other key is refused. `preset` is `last_30_days`, `last_90_days` (the
  default), `last_12_months`, `all_time` or `custom`. A custom range needs
  `start_date` and `end_date` as `YYYY-MM-DD`, with the end no later than
  today and the range no longer than ten years.
- **`segment`** may hold only `chart`, `key` and `series`. `chart` is one
  of `amputation_level`, `amputation_cause`, `not_recorded`,
  `device_type`, `device_status`, `abandonment_reason`, `contact_success`,
  `overdue` or `followup_volume`. `key` is the bar's label as
  `getInsights` sent it (for the weekly charts, the `week_start`).
  `series` is needed for `overdue` (`overdue` or `critical`) and
  `followup_volume` (`scheduled` or `completed`), and refused for the
  others.

### Deploy order: backend, then the page

There are two pull requests. Merge the **backend** one first and the
**Insights page** one second, then do one deploy (v12) for both.

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. On GitHub, when the backend pull request's **tests** and **lint** checks
   are green, click **Merge pull request**.
3. When the Insights page pull request's checks are green, click **Merge
   pull request** on it too.
4. In the same private window, open the repo's `backend/Code.gs` on
   GitHub (the **Code** tab, folder `backend`, file `Code.gs`, not anything
   under `backend/tests/`), click the copy icon next to **Raw**. In the
   Apps Script editor click `Code.gs` in the left list, press **Ctrl+A**,
   **Ctrl+V**, then **Ctrl+S**.
5. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v12 insights page`, and click **Deploy**. The URL stays the same.
6. In the editor's function menu choose `testGetInsightsData` and press
   **Run**. The Execution log ends with `"ok": true`, a `"date_range"`
   labelled `"Last 90 days"`, and `"rows_aggregated"` with your patient,
   follow-up and device row counts. The **Audit Log** tab's newest row is
   `view_insights` in your name.

Between steps 3 and 5 (a few minutes) the Insights page shows "Unknown
action". That is expected; it goes away once v12 is deployed.

### Checking the page

1. Open https://bbabalwa-tech.github.io/amputee-rehab-tracker/ in a
   private window, press **Ctrl+Shift+R** and sign in. The header has a
   new **Insights** link. Click it.
2. The page opens on **Last 90 days**. Three cards show: **Patient mix**,
   **Device inventory** and **Operational health**. Under Patient mix, an
   amber-edged **Data quality** line says how many patients have no side,
   level or cause recorded (after the Session 13 migration, most DEMO
   patients have no side yet).
3. The Devices tab is empty until devices are added on patient pages, so
   the three device charts say there are no devices yet. Add one or two
   on patient pages, then press **Refresh** on the Insights page.
4. Press a bar, for example **Transtibial (below knee)**. A panel opens
   listing those patients, each name a link to their record. The Audit
   Log's newest row is `view_insights_drilldown`.
5. Change the range to **Custom range**, pick two dates in the date
   pickers and press **Show**. The weekly charts redraw for those weeks.
6. Press **Copy chart as PNG** on any chart and paste into a chat or
   document: the chart arrives as a picture.
7. On a phone (or with the browser window made narrow), the charts stack
   one under the other and nothing runs off the screen.

### If something goes wrong

- **"Unknown action" on the Insights page**: v12 is not deployed yet. Do
  steps 4 and 5 above.
- **"The server reported a problem: Tab "Audit Log" was not found"**: the
  Audit Log tab was renamed. Put its name back to `Audit Log`. Nothing is
  shown until the read can be logged.

## Session 14.5: addPatient ready for the Add patient page (v13)

The new **Add patient** page (`new-patient.html`) is the first page that
sends `addPatient`. Before it could, `addPatient` needed three changes:

- **A new patient starts as `active`.** Before, a patient added without a
  `status` had a blank status, so the dashboard did not count them and the
  daily scheduling run skipped them ("no status"). Now `addPatient` sets
  `status` to `active` when none is sent. A status that is sent (for
  example by `testAddPatient`) is kept, and still checked against the
  dropdown list.
- **A field that is not a Patients column is refused.** Before, a field
  with a misspelt name (for example `next_of_kin` instead of
  `next_of_kin_name`) was dropped without a word and the patient was saved
  without it. Now the whole request is refused with "Not a column on the
  Patients tab: next_of_kin." and nothing is written. `updatePatient` has
  worked this way since Session 9.
- **The Audit Log row is `create_patient`**, to match `create_followup`,
  `create_device` and `update_patient`. Rows written before v13 still say
  `create`; nothing reads that word, so the two can sit side by side.

Values are also tidied the same way as in `updatePatient`: text is
trimmed, a list or object is refused, and a field sent empty is left out.

`appsscript.json` did not change, so Google asks for no new permission.
There is no one-off function to run and no change to the Sheet.

### Deploy order: backend first, then the page

1. Open a private window (**Ctrl+Shift+N**) and sign in to
   https://script.google.com as blossworkflows@gmail.com only. Open the
   Apps Script project **Amputee Rehab Tracker Backend**.
2. On GitHub, when the backend pull request's **tests** and **lint** checks
   are green, click **Merge pull request**.
3. In the same private window, open the repo's `backend/Code.gs` on
   GitHub (the **Code** tab, folder `backend`, file `Code.gs`, not anything
   under `backend/tests/`), click the copy icon next to **Raw**. In the
   Apps Script editor click `Code.gs` in the left list, press **Ctrl+A**,
   **Ctrl+V**, then **Ctrl+S**.
4. Click **Deploy**, then **Manage deployments**, select the deployment,
   click the pencil (**Edit**), choose **New version**, type
   `v13 add patient`, and click **Deploy**. The URL stays the same.
5. Only now merge the **Add patient page** pull request. If the page goes
   live before v13, a patient added from it is saved with a blank status
   and the Audit Log row says `create`.

### Checking it

1. In the editor's function menu choose `testAddPatient` and press
   **Run**. The Execution log ends with `{"ok":true,"patient_id":"..."}`.
2. On the **Patients** tab the newest row is "TEST Fake Patient" with
   status `active` and `created_by` your email. On the **Audit Log** tab the
   newest row is `create_patient` with the same patient_id.

### If something goes wrong

- **"Not a column on the Patients tab: ..."** when the Add patient page
  saves: a header on the Patients tab was renamed in the Sheet. Put it back
  to the name the message gives (the page sends the column names listed
  for Tab 1 in the V1 build spec).

## Adding and removing staff

The **Staff** tab in the clinic's Sheet is the list of everyone who may use
the tracker. One row per person:

| Column      | What to type                                              |
| ----------- | --------------------------------------------------------- |
| `email`     | The Google account they sign in with                      |
| `full_name` | Their name                                                |
| `role`      | `admin` or `staff` (both can read, add and edit, for now) |
| `active`    | `yes` to let them in, `no` to stop them                   |
| `added_at`  | Today's date                                              |
| `added_by`  | Your email                                                |

- **To remove someone, change `active` to `no`. Never delete the row**, so the
  record of who had access, and when, stays.
- Keep one row per email. If an email is on two rows, that person is refused
  until the extra row is removed, because two rows could disagree.
- Changes work on the person's next page load. No redeploy is needed.

## Testing the web app from the command line

With no sign-in token, every request is refused and nothing is written.

Windows (Command Prompt, not PowerShell), with `URL` replaced by the web app URL:

```
curl -L -d "{\"action\":\"getDashboard\"}" "URL"
```

The reply is
`{"ok":false,"code":"auth_required","error":"Please sign in with Google to use the tracker."}`.
`-L` matters: Google answers with a redirect to the real result, and `-L`
tells curl to follow it.

Adding a test patient now happens with `testAddPatient` in the Apps Script
editor (it runs inside your account, so it needs no token).

### Adding a follow-up from the command line

This needs a real sign-in token, so you can see the server accept a write
from outside the page. The token is valid for one hour and lets whoever has
it use the tracker as you, so never paste it in a chat, email or file you
keep.

1. Open the dashboard page, sign in, then press **F12** (on your laptop:
   **Fn+F12**) and click the **Console** tab.
2. Type `idToken` and press **Enter**. Copy the long text it shows, without
   the quote marks.
3. Open **Notepad** and paste this, with `TOKEN` replaced by that text:

```
{"action":"addFollowup","id_token":"TOKEN","followup":{"patient_id":"b5b7a6b6-ee78-4ead-a352-d6391b9637b3","scheduled_date":"2026-12-18","followup_type":"ad_hoc","contact_successful":"yes","contact_method":"phone","contact_attempted_date":"2026-12-18","notes_free_text":"TEST follow-up from curl"}}
```

4. Save it as `body.json` in your **Downloads** folder (in the save box,
   set **Save as type** to **All files**).
5. Open **Command Prompt**, type `cd Downloads` and press **Enter**.
6. Run this, with `URL` replaced by the web app URL:

```
curl -L -d @body.json "URL"
```

7. The reply is `{"ok":true,"followup_id":"...","contact_logged":true}`, and
   the Followups Table has a new row for TEST Fake Patient.
8. Delete `body.json` afterwards, because it holds your token.

To see a refusal, change `ad_hoc` to `monthly` and run step 6 again. The
reply is `"ok":false` with "followup_type must be one of: week_2, week_6,
month_3, month_6, year_1, ad_hoc." and nothing is written.

## Running the offline tests

These check the dashboard counting and the sign-in rules on your own computer
with made-up rows. No Google account or internet is needed. They need Node.js
18 or newer.

1. Open **Command Prompt** in the repo folder.
2. Run:

```
npm test
```

3. The last lines should say `# pass 117` and `# fail 0`.

## Security

- Every request needs a Google sign-in token. The backend asks Google to
  confirm the token is genuine, not expired, has a verified email, and was
  made for this tracker's client ID. Then it checks the email is active on
  the Staff tab.
- The web app still runs as the owner ("Execute as: Me") with access set to
  "Anyone". "Anyone" is needed so the dashboard page can reach it; the token
  check is what keeps people out.
- `created_by` on new patients and `user_email` in the Audit Log now record
  the signed-in staff member, not the owner.
- Refused sign-ins from real Google accounts are written to the Audit Log as
  `denied`. Requests with no token or a fake one are refused without a log
  row, so nobody can fill the Sheet with junk rows.
- Dashboard reads are not written to the Audit Log yet (planned for V2).
- The dashboard can now write: each **Called ✓** or **Attempted** press adds
  one Followups row and one Audit Log row, recorded under the signed-in
  staff member's email. Follow-up rows are only ever added, never changed or
  deleted, so the history of every call stays.
- Values that people type are saved as plain text, never as formulas. A
  name typed as `=HYPERLINK(...)` is shown as that text and never runs.
- Still use fake patients only until the POPIA steps in section 5 of the V1
  build spec are done, starting with a signed Operator Agreement.
