# Drive knowledge: setup (for Akhil)

TaskHub keeps a searchable index of the **text** of the company's Google Drive files (quotations, floor plans, BOQs, the bank report, agreements, notes). Drive stays the only place files are uploaded. TaskHub never copies a file; it stores extracted text, chunks, embeddings and metadata in its own Postgres, and the assistants answer with a link to the Drive file they used. Access to Drive is **read-only**.

Until the steps below are done the feature stays off: the app starts normally and logs one line, `[knowledge] Drive knowledge is off: GOOGLE_DRIVE_SA_JSON is not set ...`.

## 1. Create the service account (about 10 minutes)

1. Open <https://console.cloud.google.com/> and sign in with the company Google account.
2. Create a project (top bar, project picker, **New project**), for example `taskhub-drive`.
3. **APIs & Services > Library**, search **Google Drive API**, press **Enable**.
4. **APIs & Services > Credentials > Create credentials > Service account**. Name it `taskhub-drive-reader`. Skip the optional role and user-access steps and press **Done**. No Google Cloud role is needed.
5. Open the new service account, tab **Keys > Add key > Create new key > JSON > Create**. A `.json` file downloads. This is the key; treat it like a password and never commit it, paste it into chat or e-mail it.
6. Copy the service account's e-mail address (it looks like `taskhub-drive-reader@taskhub-drive.iam.gserviceaccount.com`).

## 2. Share the folders with it (Viewer only)

For each folder, in Google Drive: right-click the folder > **Share** > paste the service account's e-mail > role **Viewer** > uncheck "Notify people" > **Share**. Subfolders and files inside are included automatically, also the ones added later.

The two hospital folders:

| Folder | Folder id |
|---|---|
| DPR Related | `1E_ifnlgxCdRtA302dRLLdNQOU4V7ecGQ` |
| Hospital Related | `12zXPPFS4A2GX60fcDa0uyQnfh-zXQtFx` |

(The folder id is the last part of the folder's web address.)

## 3. Add the variables on Railway (backend service > Variables)

| Variable | Value |
|---|---|
| `GOOGLE_DRIVE_SA_JSON` | the **whole contents** of the downloaded key file (or base64 of it) |
| `KNOWLEDGE_FOLDERS` | `1E_ifnlgxCdRtA302dRLLdNQOU4V7ecGQ,12zXPPFS4A2GX60fcDa0uyQnfh-zXQtFx` (comma-separated; this is also the default) |

Optional (defaults in brackets): `KNOWLEDGE_BUSINESS_MATCH` (`%health%care%`: the business whose name matches owns the folders), `KNOWLEDGE_SYNC_MINUTES` (20), `KNOWLEDGE_ENABLED` (true once the key is set; `false` switches it off), `OPENAI_EMBED_MODEL` (`text-embedding-3-small`), `KNOWLEDGE_VISION_MAX_PER_RUN` (40 pictures or scans read per run), `KNOWLEDGE_MAX_FILE_MB` (25), and the price variables `OPENAI_PRICE_CHAT_IN`, `OPENAI_PRICE_CHAT_OUT`, `OPENAI_PRICE_VISION_IN`, `OPENAI_PRICE_VISION_OUT`, `OPENAI_PRICE_EMBED` (US dollars per 1M tokens, used only for the cost figures; check them against OpenAI's price page and your `OPENAI_MODEL`). `OPENAI_API_KEY` must already be set.

## 4. Redeploy and check

Redeploy the backend. The deploy log shows `114_drive_knowledge.sql executed successfully`, then `[knowledge] Drive knowledge is on: 2 folder(s), every 20 minute(s).` One minute later the first sync starts. In the app, **Organisation > Documents** shows the status, **Sync now**, failed files with **Retry**, and the cost this month.

The first run lists everything and reads at most 40 pictures or scans; the rest wait for the next runs (so about 10 runs for 360 photos, a few hours). After that only new or changed files are read. Removing a file from Drive (or the folder) removes it from the index at the next run.

## If something is wrong

- `The folder is not shared with the service account`: step 2 was missed for that folder id (Documents panel shows it per folder).
- `GOOGLE_DRIVE_SA_JSON is not a service account key`: the value is not the key file's contents.
- `pgvector is not available`: the database has no `vector` extension; search still works by keywords. On Supabase run `create extension vector;` once (Database > Extensions) and redeploy.
- Never fix the data by hand in the database; use **Sync now** or **Retry**, or fix the code in a new PR.

## Cost

Reading is billed by OpenAI per file once (embeddings, one classification per file, and vision for pictures and scanned PDFs); a file is read again only when it changes. Each assistant question adds one embedding and the answer. The Documents panel and `GET /api/knowledge/status` show the real spend per purpose (`ai_usage` table).

## Questions to ask after the deploy, on the real folders

1. Which oxygen pipeline quote is cheaper per outlet, Bharath or Alpine? (expect the two quotes and the comparison sheet)
2. How many AC units are on floor 2 and what types? (expect the AC plan / floor plan files)
3. What did KONE quote for the lifts and does it include a bed lift?
4. Which quotations are older than 30 days? (expect the quote dates)
5. What is the total project cost in the bank report and how is it split? (expect the DPR / BOQ G8 files)

Each answer must name the Drive files it used, show them as links, and quote amounts exactly as the file says (with or without GST as written).
