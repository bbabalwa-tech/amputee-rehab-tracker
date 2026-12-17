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
- **GitHub Pages** will host the screens people use (the frontend). This is
  coming in Weekend 3 of the build.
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

Coming next:

- Dashboard: who is due for contact this week, who is overdue, and the contact
  success rate.
- Patient record: one patient's details and full follow-up history.
- Follow-up form: log the result of each call or visit.
- Scheduling trigger: a daily job that creates each patient's week 2, week 6,
  month 3, month 6 and year 1 follow-ups from their fitting date.

The full V1 plan is in the
[V1 build spec](https://claude.ai/artifact/Fm5Bq1CFFaVpWYRzLkySze).

## Repository layout

- `/backend/` holds the Apps Script code and the step-by-step deployment
  guide.

## Getting started

If you want to run this yourself, follow
[backend/DEPLOYMENT.md](backend/DEPLOYMENT.md). It walks through setting up
the Apps Script project, giving it permission to use your Sheet, deploying it
as a web app, and testing it.

## Security and POPIA notice

The current web app accepts requests from anyone who has its address, with no
sign-in. Until access control is added later in the build, use it only with
made-up test patients. Never enter a real patient's details.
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
