# EduSync

EduSync is a school management platform for Maldivian schools: lesson planning on NIE syllabus outcomes, attendance, FA / MA / A assessment, report cards, timetable and cover, messages, fees, canteen and more, in English and Dhivehi.

This repository turns the EduSync prototype into an app you can host yourself, with real sign-in and a database for each school.

## How it fits together

| Part | What it does | Where it runs |
| --- | --- | --- |
| `src/app.js`, `src/styles.css` | The EduSync app itself (all screens and features) | The browser |
| `src/platform.js` | Sign-in, school membership, saving to the database, file uploads, AI calls | The browser |
| `supabase/migrations/` | Database tables and the security rules that keep each school's data private | Supabase |
| `supabase/functions/ai/` | Server function that calls Claude for syllabus reading, lesson help and slides | Supabase Edge Functions |
| `scripts/build.mjs` | Builds the site into `dist/` | Your host (Netlify, Vercel or Cloudflare Pages) |

Without Supabase settings the site runs as a demo that keeps data in the browser only, which is handy for trying it out.

## Deploy it (about 30 minutes, no terminal needed)

### 1. Create the database (Supabase)

1. Sign up at [supabase.com](https://supabase.com) and create a new project. Pick the region closest to the Maldives (Singapore or Mumbai) and save the database password somewhere safe.
2. Open **SQL Editor**, paste the whole of `supabase/migrations/20261219000000_init.sql`, and press **Run**.
3. Open **Project Settings → API** and copy the **Project URL** and the **anon / publishable key**. You need both in step 3. The anon key is safe to put in a website; the security rules protect the data. Never put the `service_role` key anywhere public.

### 2. Add the AI helper (optional but recommended)

The syllabus reader, learning-intention suggestions, scheme-of-work drafts and lesson slides need Claude.

1. Get a Claude API key at [platform.claude.com](https://platform.claude.com) (this is billed separately from a claude.ai subscription).
2. In Supabase, open the Edge Functions **Secrets** page and add `ANTHROPIC_API_KEY` with your key.
3. Open **Edge Functions**, create a new function in the dashboard editor, name it `ai`, paste the contents of `supabase/functions/ai/index.ts`, and deploy it.

Without this step everything else works; the AI features show an error or fall back to their simpler non-AI version.

### 3. Put the website online (Netlify or Vercel)

1. Sign in to [Netlify](https://app.netlify.com) or [Vercel](https://vercel.com) with GitHub and import this repository. The build settings are already in `netlify.toml` / `vercel.json` (build command `npm run build`, output folder `dist`).
2. Add two environment variables before the first deploy:
   - `SUPABASE_URL` = the Project URL from step 1
   - `SUPABASE_ANON_KEY` = the anon / publishable key from step 1
3. Deploy. You get an address like `https://edusync-yourschool.netlify.app`. You can connect your own domain later in the host's domain settings.

### 4. Connect sign-in to your address

In Supabase, open **Authentication → URL Configuration**:

- **Site URL**: your website address from step 3
- **Redirect URLs**: add the same address (and your own domain if you add one later)

Sign-in links in emails will not work until this is set.

### 5. Create the school and invite people

1. Open your website and sign in with your email. Click the link in the email.
2. Choose **Setting up EduSync for a new school?**, type the school name, and create it. You are now the school's admin.
3. The school starts with the sample data. Use **School setup** and **Import data** to replace it with your real staff, classes and students, or use **Reset to sample data** in the sidebar to start over.
4. Click **Account → Manage people** to invite staff, students and parents by email. Pick their role and link them to their record (for example, the teacher "Ahmed Shifaz"), so they see the app as themselves. They join the school the first time they sign in with that email address.

## Before real student data goes in

This version is ready for a staff pilot. Know these limits before parents and students use it with real data:

- **Everyone in a school can read the whole school's data.** Data is stored per area (students, plans, messages ...), and the security rules work per area, not per record. Students and parents cannot change staff areas such as syllabi, timetable or report cards, but a technically skilled student could read other students' records. Splitting the data into per-record tables with per-record rules is the next step (Phase 1 in the project plan).
- **Last save wins.** If two people change the same area at the same moment, the later save replaces the earlier one for that area.
- **Supabase's built-in email has a low hourly limit.** Before inviting a whole school, add your own email provider under **Authentication → Emails → SMTP settings**.
- **Uploaded files** use private storage with links that last one year.
- **Google Drive picking** from the prototype is not connected in this version.
- **Back-ups:** Supabase's free plan has limited backups; use a paid plan for a real school.

## Working on it locally

```bash
npm install
npm run dev            # demo mode at http://localhost:5173
SUPABASE_URL=... SUPABASE_ANON_KEY=... npm run dev   # against your Supabase project
```

With the [Supabase CLI](https://supabase.com/docs/guides/cli) you can also apply the database and function from a terminal:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
supabase secrets set ANTHROPIC_API_KEY=...
supabase functions deploy ai
```
