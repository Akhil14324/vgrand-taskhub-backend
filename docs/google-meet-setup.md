# Google Meet setup

TaskHub makes meetings with **one company Google account**: the address in `GOOGLE_ALLOWED_ACCOUNT`, and no other.
Employees never connect their own account. A Google Workspace account is recommended; a Gmail address works when it is
the one named there.
A meeting is an event on that account's calendar with a Google Meet link; Google sends the invitations.

Only the **Google Calendar API** is needed. The Google Meet API is not used (it would only add attendance, recordings
and transcripts).

Never put the account password, client secret, tokens or keys in chat, in the app or in the repository.

## 1. Google Cloud project

1. Sign in to <https://console.cloud.google.com> with the company account.
2. Open the project picker. If the company already has a suitable project, use it; create one only if there is none.
   With Workspace, it should belong to the company's organisation.
3. **APIs & Services > Library** > "Google Calendar API" > **Enable**.

## 2. Consent screen

**Google Auth Platform** (older consoles: *OAuth consent screen*):

- **Audience: Internal.** Only the company's own accounts can authorise, and Google needs no app review.
  (With *External* in *Testing*, Google expires the authorisation after 7 days. *Internal* is not offered when the
  project is outside a Workspace organisation.)
- **A Gmail account cannot choose Internal.** Choose **External**, then **Publish app** so the status is
  **In production**. Left in *Testing*, access stops after 7 days. Until Google has verified the app, it shows an
  "unverified app" warning when the account is connected, because calendar access is a sensitive permission.
- App name `TaskHub`, and a support e-mail.
- **Data access** > add `openid`, `.../auth/userinfo.email` and `.../auth/calendar.events`.

## 3. OAuth client

**Clients > Create client** (older: *Credentials > Create credentials > OAuth client ID*):

- Type **Web application**.
- **Authorised redirect URI**, exactly:
  `https://<your backend domain>/api/google/oauth/callback`
  (for local development also `http://localhost:5000/api/google/oauth/callback`).
- Keep the **Client ID** and **Client secret** for the next step.

## 4. Workspace administrator (admin.google.com)

Skip this step for a Gmail account.

- **Apps > Google Workspace**: Calendar and Google Meet are **on** for the company account.
- **Security > Access and data control > API controls**: if third-party app access is restricted, mark the Client ID
  from step 3 as **Trusted**.

## 5. Server settings (Railway > the backend service > Variables)

| Name | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | from step 3 |
| `GOOGLE_CLIENT_SECRET` | from step 3 |
| `GOOGLE_ALLOWED_ACCOUNT` | the company account's address; no other account can be connected |
| `GOOGLE_TOKEN_KEY` | 32+ random characters, e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `GOOGLE_REDIRECT_URI` | optional; set it if the default (`PUBLIC_API_URL` or the Railway domain + `/api/google/oauth/callback`) is not what you registered |

`GOOGLE_REFRESH_TOKEN`, used by the old Meet button, is no longer read and can be removed.

Deploying applies migration `083_google_meet.sql` (new tables only).

## 6. Connect the account

1. Sign in to TaskHub as an administrator (leadership circle, or anyone given **Manage Google Meet** in access
   settings).
2. Open **Meetings** > **Connect Google account**.
3. In the Google window, sign in as the company account and allow calendar access.
4. Close the window; the Meetings page shows the connected address.

## 7. Check it for real

1. Schedule a meeting on a test task with one colleague and one outside address you can read.
2. Open the link and check that the call starts.
3. Check that both received the invitation e-mail.
4. Check that invited people can get in **without the company account being in the call**. If they are left asking to
   join, review the Meet host and access settings for that account.
5. In Supabase: `SELECT * FROM meetings ORDER BY meeting_id DESC LIMIT 5;`
6. Change the time, then cancel, and check the update and cancellation e-mails.
7. Sign in as a regular employee: no connect or disconnect buttons; they can schedule on their own tasks only.
8. After an hour, schedule another meeting (the access token has been renewed).
9. Optional: remove TaskHub at <https://myaccount.google.com/permissions>; the next meeting should ask an
   administrator to connect again, and connecting should restore it.

## How people without e-mail addresses are handled

Invitations go to the e-mail address on a person's TaskHub profile. Someone without one still gets an in-app
notification and sees the link in TaskHub; the app names them when the meeting is created.

## Troubleshooting

| Message | What to do |
|---|---|
| "Set these on the server first" | Add the variables in step 5 |
| `redirect_uri_mismatch` on Google's page | The URI in step 3 and the server's must be identical |
| "is not the company account" / "personal Google account" | Sign in as exactly `GOOGLE_ALLOWED_ACCOUNT`. A company-domain address has to be its Workspace account |
| "has to be connected again" | Access was revoked or expired, or `GOOGLE_TOKEN_KEY` changed: connect again |
| "Calendar API is not switched on" | Step 1.3 |
| "does not allow this" | Step 4, then connect again |
