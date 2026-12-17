# Backend deployment

The backend is a standalone Google Apps Script project called
**Amputee Rehab Tracker Backend**, owned by the Bloss Google account
(blossworkflows@gmail.com). The source of truth for its code is
`backend/Code.gs` in this repo. The copy inside Apps Script is pasted from here.

## Web app URL

**Demo Clinic:** `https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec`
The URL ends in `/exec`. Anyone who has it can add patients, so treat it like a
key (see "Security" below).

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
7. Send the URL in the task thread so Claude adds it above, or replace
   `PASTE_WEB_APP_URL_HERE` yourself.

## Redeploying after a code change

Use this so the URL stays the same. Making a *new* deployment gives a new URL
and the old one keeps running the old code.

1. Paste the updated `backend/Code.gs` (and `backend/appsscript.json`, if it
   changed) into the editor and save.
2. Run `testAddPatient` once. If the change needs new permissions, Google asks
   again.
3. Click **Deploy** then **Manage deployments**.
4. Select the `v1 add patient` deployment and click the pencil (**Edit**).
5. Under **Version**, choose **New version**, then click **Deploy**.

## Testing the web app URL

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
is written. Opening the URL in a browser shows "Script function not found:
doGet". That's expected: this web app only accepts POST for now. `-L` matters: Google answers a POST with a redirect to the
real result, and `-L` tells curl to follow it.

When a browser page calls this URL later, send the body with
`Content-Type: text/plain`. Apps Script can't answer the extra "may I?" check
(a CORS preflight) that browsers make for `application/json`, so that request
would fail in the browser even though curl works.

## Security

With **Who has access: Anyone**, the URL accepts requests from anyone on the
internet with no sign-in, and every row it writes says it was created by
blossworkflows@gmail.com. Use fake patients only until this is closed. The
pull request that added this file lists the options.
