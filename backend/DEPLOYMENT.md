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
  to do (`getDashboard` or `addPatient`) and carries the sign-in token.
- **GET** (opening the URL in a browser) runs `doGet`, which always answers
  with a refusal and shows no patient data.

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
    matching `create` row with the same patient_id.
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
   change needs new permissions, Google asks again.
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
13. Send the Client ID in the task thread. Claude puts it in `app.js` and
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
in `app.js` and `Code.gs` don't match, Google hasn't switched on the new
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
| 18 to 21 Dec | 11     | 1                  | 1            | 6 (6 in trouble)      | 100%         | 6          |
| 22 to 23 Dec | 11     | 0                  | 1            | 7 (6 in trouble)      | 100%         | 7          |
| 24 to 28 Dec | 11     | 0                  | 1            | 7 (6 in trouble)      | No data      | 7          |

On 18 to 21 Dec the recently due follow-up is DEMO Themba Nkosi's week 2
call, scheduled 14 Dec. On 22 Dec it becomes more than 7 days late and moves
into the table, and DEMO Grace Adams's week 6 call (scheduled 21 Dec) becomes
recently due.

### If something goes wrong

Go back to the previous version: **Deploy**, **Manage deployments**, the
pencil, choose `v3 sign-in and staff list` under **Version**, click
**Deploy**. Sign-in stays on in that version. The Recently due tile then
says **No data** until the fix is redeployed.

## Adding and removing staff

The **Staff** tab in the clinic's Sheet is the list of everyone who may use
the tracker. One row per person:

| Column      | What to type                                        |
| ----------- | --------------------------------------------------- |
| `email`     | The Google account they sign in with                |
| `full_name` | Their name                                          |
| `role`      | `admin` or `staff` (both can read and add, for now) |
| `active`    | `yes` to let them in, `no` to stop them             |
| `added_at`  | Today's date                                        |
| `added_by`  | Your email                                          |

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

## Running the offline tests

These check the dashboard counting and the sign-in rules on your own computer
with made-up rows. No Google account or internet is needed. They need Node.js
18 or newer.

1. Open **Command Prompt** in the repo folder.
2. Run:

```
npm test
```

3. The last lines should say `# pass 35` and `# fail 0`.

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
- Still use fake patients only until the POPIA steps in section 5 of the V1
  build spec are done, starting with a signed Operator Agreement.
