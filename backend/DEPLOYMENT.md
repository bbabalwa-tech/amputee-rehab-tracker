# Backend deployment

The backend is a standalone Google Apps Script project called
**Amputee Rehab Tracker Backend**, owned by the Bloss Google account
(blossworkflows@gmail.com). The source of truth for its code is
`backend/Code.gs` in this repo. The copy inside Apps Script is pasted from here.

## Web app URL

**Demo Clinic:** `https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec`

The URL ends in `/exec`. Anyone who has it can add patients and, since the
dashboard endpoint, read every patient's name and phone number on the
dashboard. Treat it like a key (see "Security" below).

The same URL does two jobs:

- **POST** (a program sending data) runs `doPost`, which adds a patient.
- **GET** (opening the URL in a browser, or a page calling `fetch(url)`) runs
  `doGet`, which returns the dashboard numbers as JSON.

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
   this is your own script. The permission list should show only Google
   Sheets and your email address. If it asks for Google Drive, step 7 didn't
   save.
10. The **Execution log** at the bottom should show
    `{"ok":true,"patient_id":"..."}`.
11. Open the Sheet **Amputee Rehab Tracker - Demo Clinic**. The **Patients** tab
    has a new row for "TEST Fake Patient" and the **Audit Log** tab has a
    matching `create` row with the same patient_id.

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

## Redeploying with the dashboard endpoint (Weekend 3 Session 5)

This change adds `getDashboardData`, `doGet` and `testGetDashboardData` to
`Code.gs`. `appsscript.json` has not changed, and no new permissions are
needed. Steps on Windows, in Chrome:

1. Open https://script.google.com and check the avatar at the top right is
   blossworkflows@gmail.com.
2. Open the project **Amputee Rehab Tracker Backend**.
3. On GitHub, open `backend/Code.gs` on the `main` branch and click
   **Copy raw file** (two overlapping squares, top right of the code).
4. In the Apps Script editor, click inside `Code.gs`, press **Ctrl+A** to
   select everything, then **Ctrl+V** to paste. Press **Ctrl+S** to save.
5. In the function menu next to **Debug**, choose `testGetDashboardData` and
   click **Run**.
6. The **Execution log** shows the dashboard numbers, starting with
   `"ok": true`. Compare them with the expected numbers in the pull request.
   The numbers depend on today's date, so they can change from one day to
   the next.
7. Click **Deploy**, then **Manage deployments**.
8. Select the `v1 add patient` deployment and click the pencil (**Edit**).
9. Under **Version**, choose **New version**. In **Description**, type
   `v2 dashboard endpoint`. Click **Deploy**.
10. Check the URL shown is the same one as in "Web app URL" above. If it
    is different, you made a new deployment by mistake: send the new URL in
    the task thread.
11. Do the three checks in "Testing the dashboard (GET)" below.

## Testing adding a patient (POST)

Replace `URL` with the web app URL. These send an obviously fake patient.

Mac (Terminal):

```
curl -L -H "Content-Type: application/json" -d '{"full_name":"TEST Web Patient","primary_phone":"0820000001"}' "URL"
```

Windows (Command Prompt, not PowerShell):

```
curl -L -H "Content-Type: application/json" -d "{\"full_name\":\"TEST Web Patient\",\"primary_phone\":\"0820000001\"}" "URL"
```

The reply should be `{"ok":true,"patient_id":"..."}` and a new row appears in
the Patients tab. To see a rejection, leave out `primary_phone`: the reply is
`{"ok":false,"error":"Missing required field(s): primary_phone."}` and nothing
is written. `-L` matters: Google answers with a redirect to the real result,
and `-L` tells curl to follow it.

When a browser page calls this URL later, send the body with
`Content-Type: text/plain`. Apps Script can't answer the extra "may I?" check
(a CORS preflight) that browsers make for `application/json`, so that request
would fail in the browser even though curl works.

## Testing the dashboard (GET)

Do all three after every redeploy. Each one should show the same numbers.

**Check 1: in the browser**

1. Open Chrome.
2. Paste the web app URL into the address bar and press **Enter**.
3. You should see text starting with `{"ok":true,"total_active_patients":`.
   If you see a Google sign-in page or "Script function not found: doGet",
   the new version is not deployed yet: redo steps 7 to 9 of the
   redeploy section.

**Check 2: from the command line**

1. Press the **Windows** key, type `cmd`, and open **Command Prompt**.
2. Type the line below, with `URL` replaced by the web app URL, and press
   **Enter**:

```
curl -L "URL"
```

3. You should see the same `{"ok":true,...}` text as in the browser.

**Check 3: from another web page (CORS)**

This proves a page on a different website (like the GitHub Pages dashboard)
is allowed to read the answer.

1. On GitHub, open `backend/browser-fetch-test.html` and click
   **Download raw file** (the down arrow, top right of the code).
2. Open your **Downloads** folder, right-click `browser-fetch-test.html`, and
   choose **Open with**, then **Google Chrome**. The address bar starts with
   `file:///`.
3. The web app URL is already filled in. Click **Fetch dashboard data**.
4. You should see **PASS** in green and the dashboard numbers below it.
5. If you see **FAIL** in red, press **F12**, click the **Console** tab, and
   copy the red message into the task thread.

Why this works: browsers only let a page read an answer from another website
if that website allows it (a rule called CORS). Apps Script can't add that
permission in our code, but Google's servers add it to web app answers when
access is "Anyone". The page has to make a plain GET with no extra headers,
which is what `fetch(url)` does.

## Running the offline tests

These check the dashboard counting on your own computer with made-up rows. No
Google account or internet is needed. They need Node.js 18 or newer.

1. Open **Command Prompt** in the repo folder.
2. Run:

```
node --test backend/tests/dashboard.test.js
```

3. The last lines should say `# pass 12` and `# fail 0`.

## Security

With **Who has access: Anyone**, the URL accepts requests from anyone on the
internet with no sign-in, and every row it writes says it was created by
blossworkflows@gmail.com. Since the dashboard endpoint, anyone with the URL
can also read the names, phone numbers and practitioners of every patient with
an overdue follow-up. Dashboard reads are not written to the Audit Log yet.
Use fake patients only until this is closed. This is tracked as
[GitHub issue #3](https://github.com/bbabalwa-tech/amputee-rehab-tracker/issues/3).
