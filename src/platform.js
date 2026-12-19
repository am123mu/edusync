// EduSync platform layer.
//
// The app (app.js) was built to run inside claude.ai, where it reaches a shared
// database, file storage, downloads and Claude through `window.claude.use(...)`.
// This file provides the same interface backed by Supabase, so the app runs on
// any static host with real sign-in:
//
//   claude.use('db')        -> Supabase table `school_docs` + realtime updates
//   claude.use('assets')    -> Supabase Storage bucket `school-files`
//   claude.use('sample')    -> Supabase Edge Function `ai` (calls the Claude API)
//   claude.use('downloads') -> a normal browser download
//
// With no Supabase settings in config.js, the app starts in demo mode and keeps
// its data in this browser only.

import { createClient } from "@supabase/supabase-js";

const cfg = window.EDUSYNC_CONFIG || {};
const BUCKET = "school-files";
const gate = document.getElementById("gate");

function startApp() {
  gate.hidden = true;
  const s = document.createElement("script");
  s.src = "app.js";
  document.body.appendChild(s);
}

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function showGate(html) {
  gate.innerHTML = `<div class="gcard"><div class="glogo">EduSync</div>${html}</div>`;
  gate.hidden = false;
}

if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
  console.info("EduSync: no Supabase settings, running in demo mode (data stays in this browser).");
  startApp();
} else {
  boot().catch((e) => {
    console.error(e);
    showGate(`<h1>Something went wrong</h1><p>${esc(e && e.message ? e.message : e)}</p><button class="gbtn" onclick="location.reload()">Try again</button>`);
  });
}

async function boot() {
  const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    // "implicit" lets a sign-in link work even when the email is opened on another
    // device or browser (the "pkce" flow only works in the browser that asked).
    auth: { persistSession: true, detectSessionInUrl: true, flowType: "implicit" },
  });
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session) return signInScreen(sb);

  await sb.rpc("accept_invites");
  const { data: mems, error } = await sb
    .from("members")
    .select("school_id, role, person_id, display_name, schools(name)")
    .eq("user_id", session.user.id);
  if (error) throw error;
  if (!mems || !mems.length) return noSchoolScreen(sb, session);

  let mem = mems[0];
  const want = localStorage.getItem("edusync.school");
  if (mems.length > 1) mem = mems.find((m) => m.school_id === want) || mem;

  window.EDUSYNC_MEMBER = {
    school: mem.school_id,
    schoolName: mem.schools && mem.schools.name,
    role: mem.role,
    person: mem.person_id || null,
    email: session.user.email,
  };
  localStorage.setItem("edusync.role", mem.role);
  installShim(sb, mem.school_id, session.user.id);
  accountChip(sb, mems, mem, session);
  startApp();
}

/* ---------- sign-in ---------- */

function signInScreen(sb) {
  showGate(`<h1>Sign in</h1>
    <p>Enter your school email address. We'll send you a link that signs you in, no password needed.</p>
    <form id="gform"><input id="gemail" type="email" required autocomplete="email" placeholder="you@school.edu.mv">
    <button class="gbtn" type="submit">Email me a sign-in link</button></form><p id="gmsg" class="gmsg"></p>`);
  document.getElementById("gform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("gemail").value.trim();
    const msg = document.getElementById("gmsg");
    msg.textContent = "Sending…";
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true },
    });
    msg.textContent = error
      ? "That didn't work: " + error.message
      : `Check ${email} for the sign-in link. You can close this tab.`;
  });
}

function noSchoolScreen(sb, session) {
  showGate(`<h1>You're signed in as ${esc(session.user.email)}</h1>
    <p>This account isn't part of a school yet. If your school already uses EduSync, ask the school administrator to invite this email address, then reload this page.</p>
    <details><summary>Setting up EduSync for a new school?</summary>
      <form id="gnew"><input id="gname" required placeholder="School name"><button class="gbtn" type="submit">Create the school, with me as admin</button></form>
    </details>
    <p id="gmsg" class="gmsg"></p><button class="glink" id="gout">Sign out</button>`);
  document.getElementById("gout").onclick = async () => {
    await sb.auth.signOut();
    location.reload();
  };
  document.getElementById("gnew").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc("create_school", { p_name: document.getElementById("gname").value.trim() });
    if (error) document.getElementById("gmsg").textContent = "Could not create the school: " + error.message;
    else location.reload();
  });
}

/* ---------- the window.claude interface ---------- */

function installShim(sb, schoolId, userId) {
  const docs = new Map(); // key -> j
  const listeners = [];
  let ready = false;

  const snapshot = () => ({
    empty: docs.size === 0,
    metadata: { fromCache: !ready },
    docs: [...docs].map(([id, j]) => ({ id, data: () => ({ j }) })),
  });
  const emit = () => {
    const snap = snapshot();
    for (const l of listeners) {
      try {
        l(snap);
      } catch (e) {
        console.error(e);
      }
    }
  };
  async function refetch(key) {
    const { data } = await sb.from("school_docs").select("key, j").eq("school_id", schoolId).eq("key", key).maybeSingle();
    if (data) docs.set(data.key, data.j);
    else docs.delete(key);
    emit();
  }

  let started = false;
  async function start(onErr) {
    if (started) return;
    started = true;
    // Rows can be large (a syllabus library), so realtime only says which key
    // changed and the row is fetched again.
    sb.channel("school-" + schoolId)
      .on("postgres_changes", { event: "*", schema: "public", table: "school_docs", filter: `school_id=eq.${schoolId}` }, (p) => {
        const key = (p.new && p.new.key) || (p.old && p.old.key);
        if (key) refetch(key);
      })
      .subscribe();
    const { data, error } = await sb.from("school_docs").select("key, j").eq("school_id", schoolId);
    if (error) {
      onErr && onErr(error);
      return;
    }
    for (const r of data) docs.set(r.key, r.j);
    ready = true;
    emit();
  }

  const db = {
    collection: () => ({
      onSnapshot(cb, onErr) {
        listeners.push(cb);
        if (ready) cb(snapshot());
        start(onErr);
        return () => listeners.splice(listeners.indexOf(cb), 1);
      },
    }),
    doc: (path) => ({
      async set({ j }) {
        const key = String(path).split("/").pop();
        const { error } = await sb
          .from("school_docs")
          .upsert({ school_id: schoolId, key, j, updated_by: userId, updated_at: new Date().toISOString() });
        if (error) {
          // 42501 = row-level security refused it: put the school's copy back.
          if (error.code === "42501") {
            refetch(key);
            throw { code: "denied", message: error.message };
          }
          throw { code: error.code, message: error.message };
        }
        docs.set(key, j);
      },
    }),
  };

  const assets = {
    async upload(file) {
      const safe = String(file.name || "file").replace(/[^\w.\-]+/g, "_").slice(-80);
      const path = `${schoolId}/${crypto.randomUUID()}-${safe}`;
      const { error } = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined });
      if (error) throw error;
      const { data, error: e2 } = await sb.storage.from(BUCKET).createSignedUrl(path, 60 * 60 * 24 * 365);
      if (e2) throw e2;
      return { id: path, url: data.signedUrl };
    },
  };

  const toB64 = (blob) =>
    new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1]);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });

  const sample = {
    async limits() {
      return { images: true };
    },
    async json(prompt, opts = {}) {
      const images = [];
      for (const b of opts.images || []) images.push({ media_type: b.type || "image/png", data: await toB64(b) });
      const { data, error } = await sb.functions.invoke("ai", {
        body: { prompt: String(prompt), images, tier: opts.modelTier || "default" },
      });
      if (error) {
        let detail = error.message;
        try {
          const b = await error.context.json();
          if (b && b.error) detail = b.error;
        } catch (_) {}
        throw { code: "ai_failed", message: detail };
      }
      if (data && data.error) throw { code: "ai_failed", message: data.error };
      return data ? data.result : null;
    },
  };

  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename || "download";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    },
  };

  const caps = { db, assets, sample, downloads };
  window.claude = {
    async use(name) {
      if (caps[name]) return caps[name];
      throw { code: "unavailable", message: name + " is not available in this version" };
    },
  };
}

/* ---------- account menu and people management ---------- */

const ROLES = [
  ["student", "Student"],
  ["parent", "Parent"],
  ["teacher", "Teacher"],
  ["leading", "Leading teacher"],
  ["principal", "Principal"],
  ["admin", "Admin"],
];
const roleLabel = (k) => (ROLES.find((r) => r[0] === k) || [k, k])[1];

function accountChip(sb, mems, mem, session) {
  const chip = document.createElement("div");
  chip.className = "acct";
  chip.hidden = true;
  chip.innerHTML = `<div class="acct-menu">
      <div class="acct-who">${esc(session.user.email)}</div>
      <div class="acct-school">${esc((mem.schools && mem.schools.name) || "")} · ${esc(roleLabel(mem.role))}</div>
      ${mems.length > 1 ? `<label>School <select class="acct-sw">${mems.map((m) => `<option value="${m.school_id}" ${m.school_id === mem.school_id ? "selected" : ""}>${esc((m.schools && m.schools.name) || m.school_id)}</option>`).join("")}</select></label>` : ""}
      ${mem.role === "admin" ? `<button class="acct-people">Manage people</button>` : ""}
      <button class="acct-out">Sign out</button>
    </div>`;
  document.body.appendChild(chip);
  window.addEventListener("edusync:account", () => (chip.hidden = !chip.hidden));
  document.addEventListener("click", (e) => {
    if (!chip.hidden && !chip.contains(e.target) && !e.target.closest('[data-a="acct"]')) chip.hidden = true;
  });
  chip.querySelector(".acct-out").onclick = async () => {
    await sb.auth.signOut();
    localStorage.removeItem("edusync.role");
    location.reload();
  };
  const sw = chip.querySelector(".acct-sw");
  if (sw)
    sw.onchange = () => {
      localStorage.setItem("edusync.school", sw.value);
      location.reload();
    };
  const pp = chip.querySelector(".acct-people");
  if (pp)
    pp.onclick = () => {
      chip.hidden = true;
      peopleDialog(sb, mem.school_id, session.user.id);
    };
}

function personOptions(role) {
  const ed = window.__edusync;
  if (!ed) return [];
  const users = ed.users() || {};
  const out = Object.entries(users)
    .filter(([, u]) => !u.role || u.role === role || (role === "principal" && u.role === "principal"))
    .map(([id, u]) => [id, u.name + (u.title ? " · " + u.title : "")]);
  if (role === "student")
    for (const s of ed.students() || []) if (!users[s.id]) out.push([s.id, `${s.name} · ${s.cls || ""}`]);
  if (role === "parent")
    for (const s of ed.students() || [])
      if (s.parent && !users[s.parent]) out.push([s.parent, `${s.parentName || "Parent"} · parent of ${s.name}`]);
  return out.sort((a, b) => a[1].localeCompare(b[1]));
}

async function peopleDialog(sb, schoolId, myId) {
  const wrap = document.createElement("div");
  wrap.className = "pdlg";
  document.body.appendChild(wrap);
  const close = () => wrap.remove();

  async function draw(note = "") {
    const [{ data: mems }, { data: invs }] = await Promise.all([
      sb.from("members").select("user_id, role, person_id, display_name").eq("school_id", schoolId),
      sb.from("invites").select("id, email, role, person_id").eq("school_id", schoolId),
    ]);
    wrap.innerHTML = `<div class="pbox" role="dialog" aria-label="Manage people">
      <h2>People with access</h2>
      <p class="pmut">Invite someone by email. When they sign in with that address they join the school with the role you choose. "Person" links the account to their record in EduSync, such as a teacher, a student or a parent.</p>
      <form class="pform"><input name="email" type="email" required placeholder="Email address">
        <select name="role">${ROLES.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
        <select name="person"></select><button class="gbtn" type="submit">Invite</button></form>
      <p class="gmsg">${esc(note)}</p>
      <table class="ptab"><thead><tr><th>Who</th><th>Role</th><th>Person</th><th></th></tr></thead><tbody>
      ${(mems || []).map((m) => `<tr><td>${esc(m.display_name || m.user_id.slice(0, 8))}</td><td>${esc(roleLabel(m.role))}</td><td>${esc(m.person_id || "")}</td><td>${m.user_id === myId ? "You" : `<button class="glink" data-rm="${m.user_id}">Remove</button>`}</td></tr>`).join("")}
      ${(invs || []).map((i) => `<tr class="pinv"><td>${esc(i.email)} (invited)</td><td>${esc(roleLabel(i.role))}</td><td>${esc(i.person_id || "")}</td><td><button class="glink" data-ri="${i.id}">Cancel</button></td></tr>`).join("")}
      </tbody></table>
      <div class="prow"><button class="gbtn ghost" data-close>Close</button></div></div>`;
    const f = wrap.querySelector(".pform");
    const fill = () => {
      f.person.innerHTML = `<option value="">No linked record</option>` + personOptions(f.role.value).map(([id, l]) => `<option value="${esc(id)}">${esc(l)}</option>`).join("");
    };
    f.role.onchange = fill;
    fill();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const { error } = await sb.from("invites").insert({
        school_id: schoolId,
        email: f.email.value.trim().toLowerCase(),
        role: f.role.value,
        person_id: f.person.value || null,
      });
      draw(error ? "Could not invite: " + error.message : `Invited ${f.email.value.trim()}. Ask them to sign in at ${location.origin}.`);
    };
    wrap.querySelector("[data-close]").onclick = close;
    wrap.querySelectorAll("[data-rm]").forEach(
      (b) =>
        (b.onclick = async () => {
          const { error } = await sb.from("members").delete().eq("school_id", schoolId).eq("user_id", b.dataset.rm);
          draw(error ? "Could not remove: " + error.message : "Removed.");
        }),
    );
    wrap.querySelectorAll("[data-ri]").forEach(
      (b) =>
        (b.onclick = async () => {
          await sb.from("invites").delete().eq("id", b.dataset.ri);
          draw("Invite cancelled.");
        }),
    );
  }
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) close();
  });
  draw();
}
