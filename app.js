const $ = (s) => document.querySelector(s);
const mem = {};
const load = (k, d) => {
  try {
    const v = localStorage.getItem(k);
    if (v !== null) return JSON.parse(v);
  } catch {}
  return k in mem ? mem[k] : d;
};
const save = (k, v) => {
  mem[k] = v;
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

const API_BASE = (window.APP_CONFIG?.API_BASE || 'http://localhost:4000').replace(/\/$/, '');
const WS_BASE = (window.APP_CONFIG?.WS_BASE || API_BASE.replace(/^http/, 'ws')).replace(/\/$/, '');

/* ---------- Role setup: each role gets a different interface ---------- */
const ROLE_UI = {
  STUDENT: {
    label: 'Student',
    types: ['Assignment', 'Project', 'Exam', 'Quiz', 'Other'],
    courseH: 'My courses',
    addTask: 'New task',
    sub: 'Student workspace',
    stats: ['Pending', 'Completed', 'Overdue', 'Due in 7 days'],
    emptyCourses: 'You have not added any courses yet. Add the courses you are taking and they will appear here.',
  },
  INSTRUCTOR: {
    label: 'Instructor',
    types: ['Lecture', 'Online Session', 'Assignment', 'Project', 'Exam', 'Quiz', 'Attendance', 'Grading', 'Other'],
    courseH: 'Courses I teach',
    addTask: 'New teaching task',
    sub: 'Instructor workspace',
    stats: ['To do', 'Done', 'Overdue', 'Lectures & sessions (7 days)'],
    emptyCourses: 'You have not added any courses yet. Add the courses you teach and they will appear here.',
  },
  SUPER_ADMIN: { label: 'Admin' },
};
const roleLabel = (r) => ROLE_UI[r]?.label || r || '';

/* ---------- Dates: the UI uses dd/mm/yyyy, the API uses yyyy-mm-dd ---------- */
const isoToDmy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};
const dmyToIso = (txt) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(txt).trim());
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const d = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  if (d.getFullYear() !== Number(yyyy) || d.getMonth() !== Number(mm) - 1 || d.getDate() !== Number(dd)) return null;
  return `${yyyy}-${mm}-${dd}`;
};
const fmtDateTime = (v) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const dayDiff = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(y, m - 1, d) - today) / 864e5);
};
const fmtSize = (b) => {
  b = Number(b) || 0;
  return b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;
};

const CHECK =
  '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CLIP =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M11.5 6.5l-4.6 4.6a1.6 1.6 0 01-2.3-2.3l5-5a2.6 2.6 0 013.7 3.7l-5.3 5.3a3.6 3.6 0 01-5.1-5.1L8 1.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

/* ---------- State ---------- */
let user = null;
let courses = [];
let tasks = [];
let analytics = [];
let notifications = [];
let editTask = null;
let mode = 'login';
let lastDeleted = null;
let toastT;
let fStatus = 'all';
let ws = null;
let pendingDelete = null;
let adminTab = 'overview';
let logPage = 1;

/* ---------- API + auth ---------- */
const getTokens = () => load('stm:tokens', null);
const setTokens = (t) => save('stm:tokens', t);

async function refreshAccessToken() {
  const tokens = getTokens();
  if (!tokens?.refreshToken) return null;
  const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: tokens.refreshToken }),
  }).catch(() => null);
  if (!res || !res.ok) {
    if (res) setTokens(null);
    return null;
  }
  const next = await res.json();
  setTokens(next);
  return next.accessToken;
}

async function api(path, options = {}, retried = false) {
  const tokens = getTokens();
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (tokens?.accessToken) headers.set('Authorization', `Bearer ${tokens.accessToken}`);

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (res.status === 401 && !retried && tokens?.refreshToken) {
    const newAccess = await refreshAccessToken();
    if (newAccess) return api(path, options, true);
  }
  if (res.status === 401 && user && !path.includes('/auth/')) forceLogout();
  return res;
}

const errMsg = async (res, fallback) => (await res.json().catch(() => ({}))).error || fallback;

/* ---------- Login / register ---------- */
function setMode(m) {
  mode = m;
  const r = m === 'reg';
  $('#tabLogin').classList.toggle('on', !r);
  $('#tabReg').classList.toggle('on', r);
  $('#tabLogin').setAttribute('aria-selected', !r);
  $('#tabReg').setAttribute('aria-selected', r);
  $('#nameF').hidden = !r;
  $('#roleF').hidden = !r;
  $('#authBtn').textContent = r ? 'Create account' : 'Log in';
  $('#authTitle').textContent = r ? 'Create your account' : 'Welcome back';
  $('#authLead').textContent = r
    ? 'Choose your role and start organizing your courses.'
    : 'Log in to see your tasks and deadlines.';
  $('#aPass').autocomplete = r ? 'new-password' : 'current-password';
  setAuthMsg('');
}
function setAuthMsg(text, ok = false) {
  $('#authErr').textContent = text;
  $('#authErr').classList.toggle('ok', ok);
}
$('#tabLogin').onclick = () => setMode('login');
$('#tabReg').onclick = () => setMode('reg');
document.querySelectorAll('input[name="aRole"]').forEach((r) =>
  r.addEventListener('change', () => {
    $('#adminHint').hidden = document.querySelector('input[name="aRole"]:checked').value !== 'ADMIN';
  })
);

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#aEmail').value.trim().toLowerCase();
  const pass = $('#aPass').value;
  const name = $('#aName').value.trim();
  const role = document.querySelector('input[name="aRole"]:checked').value;

  if (!/^\S+@\S+\.\S+$/.test(email)) return setAuthMsg('Enter a valid email address.');
  if (pass.length < 6) return setAuthMsg('Use a password with at least 6 characters.');
  if (mode === 'reg' && name.length < 2) return setAuthMsg('Enter your name.');

  const endpoint = mode === 'reg' ? '/api/v1/auth/register' : '/api/v1/auth/login';
  const payload = mode === 'reg' ? { fullName: name, email, password: pass, role } : { email, password: pass };

  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 202 && data.pendingApproval) {
      // Admin request sent: nothing to log into yet.
      $('#authForm').reset();
      setMode('login');
      $('#aEmail').value = email;
      return setAuthMsg(data.message, true);
    }
    if (!res.ok) {
      const d = data.details && Object.values(data.details).flat()[0];
      return setAuthMsg(d ? `${data.error}: ${d}` : data.error || 'Authentication failed.');
    }

    setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
    save('stm:user', data.user);
    await start(data.user);
  } catch {
    setAuthMsg('Unable to reach backend server.');
  }
});

$('#showPw').onchange = (e) => {
  $('#aPass').type = e.target.checked ? 'text' : 'password';
};

async function logout() {
  const tokens = getTokens();
  if (tokens?.refreshToken) {
    await fetch(`${API_BASE}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    }).catch(() => {});
  }
  forceLogout();
}
function forceLogout() {
  if (ws) {
    ws.close();
    ws = null;
  }
  clearInterval(adminTimer);
  setTokens(null);
  save('stm:user', null);
  user = null;
  courses = [];
  tasks = [];
  analytics = [];
  notifications = [];
  document.body.className = '';
  $('#authForm').reset();
  setMode('login');
  show();
}
$('#logout').onclick = logout;
$('#adminLogout').onclick = logout;

function connectWs() {
  const tokens = getTokens();
  if (!tokens?.accessToken) return;
  if (ws) ws.close();
  ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(tokens.accessToken)}`);
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'NOTIFICATION' && msg.notification) {
        notifications.unshift(msg.notification);
        renderNotifications();
        toast(msg.notification.message);
      }
    } catch {}
  };
}

/* ---------- Start / show ---------- */
let adminTimer = null;

async function start(u) {
  user = u;
  const displayName = u.full_name || u.name || u.email;
  const first = displayName.split(/\s+/)[0];
  const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  document.body.className = `role-${String(u.role || 'STUDENT').toLowerCase()}`;
  show();
  connectWs();

  if (u.role === 'SUPER_ADMIN') {
    $('#adminName').textContent = displayName;
    $('#adminEmail').textContent = u.email;
    $('#adminAvatar').textContent = initials;
    adminTab = 'overview';
    logPage = 1;
    renderAdmin();
    clearInterval(adminTimer);
    adminTimer = setInterval(() => {
      if (!document.hidden && (adminTab === 'users' || adminTab === 'overview')) renderAdmin(true);
    }, 20000);
    return;
  }

  const ui = ROLE_UI[u.role] || ROLE_UI.STUDENT;
  const h = new Date().getHours();
  $('#hello').textContent = `${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}, ${first}`;
  $('#dateLine').textContent =
    new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) +
    ` · ${ui.sub}`;
  $('#whoName').textContent = displayName;
  $('#roleTag').textContent = ui.label;
  $('#whoEmail').textContent = u.email;
  $('#avatar').textContent = initials;
  $('#courseH').textContent = ui.courseH;
  $('#addBtn').textContent = ui.addTask;
  ['#sLbl1', '#sLbl2', '#sLbl3', '#sLbl4'].forEach((s, i) => ($(s).textContent = ui.stats[i]));
  $('#fType').innerHTML = ui.types.map((t) => `<option>${esc(t)}</option>`).join('');
  await Promise.all([refreshAll(), fetchNotifications()]);
}

function show() {
  const admin = user?.role === 'SUPER_ADMIN';
  $('#auth').hidden = !!user;
  $('#app').hidden = !user || admin;
  $('#adminApp').hidden = !user || !admin;
}

/* ---------- Courses (nothing built in: only what the user added) ---------- */
const opts = (list) => list.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');

async function fetchCourses() {
  const res = await api('/api/v1/courses');
  if (!res.ok) return;
  courses = (await res.json()).courses || [];
  const titles = courses.map((c) => c.title);

  const keep = $('#fSubject').value;
  $('#fSubject').innerHTML = '<option value="all">All courses</option>' + opts(titles);
  $('#fSubject').value = titles.includes(keep) ? keep : 'all';
  $('#fSub').innerHTML = '<option value="">Choose a course</option>' + opts(titles);
  render();
}

async function refreshAll() {
  await fetchCourses();
  await Promise.all([fetchTasks(), fetchAnalytics()]);
}

const hueOf = (title) => courses.find((c) => c.title === title)?.hue ?? 220;

function openCourseDlg() {
  $('#courseErr').textContent = '';
  $('#cTitle').value = '';
  $('#cCode').value = '';
  $('#courseDlg').showModal();
  $('#cTitle').focus();
}
$('#addCourseBtn').onclick = openCourseDlg;
$('#courseCancel').onclick = () => $('#courseDlg').close();

$('#courseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#cTitle').value.trim();
  const code = $('#cCode').value.trim();
  if (!title) return ($('#courseErr').textContent = 'Enter the course name.');
  if (code && code.length < 2) return ($('#courseErr').textContent = 'The course code needs at least 2 characters.');

  const body = { title };
  if (code) body.code = code;
  const res = await api('/api/v1/courses', { method: 'POST', body: JSON.stringify(body) });
  if (res.status === 409) return ($('#courseErr').textContent = 'You already have a course with that name.');
  if (!res.ok) return ($('#courseErr').textContent = await errMsg(res, 'Could not add the course.'));

  $('#courseDlg').close();
  toast(`Added "${title}".`);
  await refreshAll();
});

/* Delete course (sidebar × button and Course Completion cards) */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-del-course]');
  if (!b) return;
  e.stopPropagation();
  const c = courses.find((x) => Number(x.id) === Number(b.dataset.delCourse));
  if (!c) return;
  pendingDelete = c;
  const a = analytics.find((x) => Number(x.id) === Number(c.id));
  const n = a ? a.total : 0;
  $('#delMsg').textContent =
    `"${c.title}" will be permanently deleted` +
    (n ? ` together with its ${n} task${n === 1 ? '' : 's'} and any attached files.` : '.') +
    ' This cannot be undone.';
  $('#delErr').textContent = '';
  $('#delConfirm').disabled = false;
  $('#delDlg').showModal();
});
$('#delCancel').onclick = () => {
  pendingDelete = null;
  $('#delDlg').close();
};
$('#delConfirm').onclick = async () => {
  if (!pendingDelete) return;
  const c = pendingDelete;
  $('#delConfirm').disabled = true;
  const res = await api(`/api/v1/courses/${c.id}`, { method: 'DELETE' });
  if (res.status === 204 || res.status === 404) {
    pendingDelete = null;
    $('#delDlg').close();
    if ($('#fSubject').value === c.title) $('#fSubject').value = 'all';
    lastDeleted = null;
    toast(`Deleted "${c.title}".`, false);
    await refreshAll();
  } else {
    $('#delConfirm').disabled = false;
    $('#delErr').textContent = await errMsg(res, 'Could not delete the course.');
  }
};

/* ---------- Data fetching ---------- */
async function fetchTasks() {
  const params = new URLSearchParams({
    q: $('#q').value.trim(),
    subject: $('#fSubject').value || 'all',
    status: fStatus,
    deadline: $('#fDeadline').value,
    limit: '100',
  });
  const res = await api(`/api/v1/tasks?${params.toString()}`);
  if (res.ok) {
    tasks = (await res.json()).items || [];
    render();
  }
}

async function fetchAnalytics() {
  const res = await api('/api/v1/tasks/analytics');
  if (res.ok) {
    analytics = (await res.json()).byCourse || [];
    renderChart();
  }
}

async function fetchNotifications() {
  const res = await api('/api/v1/workflows/notifications');
  if (res.ok) {
    notifications = (await res.json()).notifications || [];
    renderNotifications();
  }
}

function renderChart() {
  if (!analytics.length) {
    $('#courseChart').innerHTML = `<div class="chart-empty"><p>${esc(ROLE_UI[user?.role]?.emptyCourses || '')}</p><button class="btn sm" data-add-course type="button">Add your first course</button></div>`;
    return;
  }
  $('#courseChart').innerHTML = analytics
    .map((row) => {
      const pct = row.total ? Math.round((row.completed / row.total) * 100) : 0;
      return `<div class="chart-card">
        <div class="chart-top"><b title="${esc(row.subject)}">${esc(row.subject)}</b>
          <button class="chart-del" type="button" data-del-course="${row.id}" aria-label="Delete course ${esc(row.subject)}" title="Delete course">Delete</button></div>
        <svg viewBox="0 0 100 10" width="100%" height="10" aria-hidden="true">
          <rect x="0" y="0" width="100" height="10" rx="5" fill="#ece9f8"></rect>
          <rect x="0" y="0" width="${pct}" height="10" rx="5" fill="hsl(${row.hue} 70% 50%)"></rect>
        </svg>
        <div class="chart-meta"><span>${row.completed}/${row.total} done (${pct}%)</span><span>${row.overdue} overdue</span></div>
      </div>`;
    })
    .join('');
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-add-course]')) openCourseDlg();
});

function renderNotifications() {
  $('#notifCount').textContent = String(notifications.length);
  $('#notifPanel').innerHTML = notifications.length
    ? notifications
        .slice(0, 8)
        .map((n) => `<div class="notif-item"><span>${esc(n.message)}</span><small>${esc(n.channel)}</small></div>`)
        .join('')
    : '<div class="notif-item"><span>No notifications yet.</span></div>';
}
$('#notifBtn').onclick = () => {
  $('#notifPanel').hidden = !$('#notifPanel').hidden;
};
$('#runRemindersBtn').onclick = async () => {
  const res = await api('/api/v1/workflows/reminders/run', { method: 'POST' });
  if (res.ok) {
    const info = await res.json();
    toast(`Reminder check complete: ${info.notificationsCreated} notification(s) sent.`, false);
    await fetchNotifications();
  }
};

/* ---------- Attachments ---------- */
const PREVIEW = /^(application\/pdf|image\/(png|jpeg)|text\/plain)$/;

async function openAttachment(id, name, mime, forceDownload) {
  const preview = !forceDownload && PREVIEW.test(mime || '');
  // Open the tab synchronously so the popup blocker allows it.
  const tab = preview ? window.open('', '_blank') : null;
  const res = await api(`/api/v1/workflows/attachments/${id}/file`);
  if (!res.ok) {
    if (tab) tab.close();
    return toast(await errMsg(res, 'Could not open the file.'), false);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (tab) {
    tab.location.href = url;
  } else {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

const fileChip = (f) =>
  `<span class="file-chip">
    <button type="button" class="file-open" data-a="file" data-fid="${f.id}" data-name="${esc(f.file_name)}" data-mime="${esc(f.mime_type)}" title="Open ${esc(f.file_name)}">${CLIP}<span class="fn">${esc(f.file_name)}</span><small>${fmtSize(f.size_bytes)}</small></button>
    <button type="button" class="file-dl" data-a="filedl" data-fid="${f.id}" data-name="${esc(f.file_name)}" data-mime="${esc(f.mime_type)}" aria-label="Download ${esc(f.file_name)}" title="Download">↓</button>
  </span>`;

/* ---------- Rendering ---------- */
function rel(t) {
  if (t.done) return { txt: 'Completed', cls: '' };
  const n = dayDiff(t.due);
  if (n < 0) return { txt: `Overdue by ${-n} day${n === -1 ? '' : 's'}`, cls: 'late' };
  if (n === 0) return { txt: 'Due today', cls: 'soon' };
  if (n === 1) return { txt: 'Due tomorrow', cls: 'soon' };
  return { txt: `In ${n} days`, cls: '' };
}

function render() {
  if (!user || user.role === 'SUPER_ADMIN') return;
  const pend = tasks.filter((t) => !t.done);
  const done = tasks.length - pend.length;
  const inWeek = (t) => t.due && dayDiff(t.due) >= 0 && dayDiff(t.due) <= 7;
  $('#sPend').textContent = pend.length;
  $('#sDone').textContent = done;
  $('#sOver').textContent = pend.filter((t) => t.due && dayDiff(t.due) < 0).length;
  $('#sWeek').textContent =
    user.role === 'INSTRUCTOR'
      ? pend.filter((t) => inWeek(t) && (t.type === 'Lecture' || t.type === 'Online Session')).length
      : pend.filter(inWeek).length;
  const p = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  $('#pct').textContent = p + '%';
  $('#pctBar').style.width = p + '%';
  $('#cAll').textContent = tasks.length;
  $('#cPend').textContent = pend.length;
  $('#cDone').textContent = done;

  document.querySelectorAll('#seg button').forEach((b) => {
    const on = b.dataset.s === fStatus;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  });

  const fs = $('#fSubject').value;
  $('#navAll').classList.toggle('on', fs === 'all');
  $('#courseNav').innerHTML = courses.length
    ? courses
        .map(
          (c) => `<div class="nav-row">
        <button class="nav-btn${fs === c.title ? ' on' : ''}" data-sub="${esc(c.title)}" style="--h:${c.hue}">
          <span class="nm"><i class="dot"></i>${esc(c.title)}</span>
          <span class="n">${c.pending_count}</span>
        </button>
        <button class="nav-del" type="button" data-del-course="${c.id}" aria-label="Delete course ${esc(c.title)}" title="Delete course">×</button>
      </div>`
        )
        .join('')
    : `<p class="nav-empty">No courses yet.<br>Click “+ Add” to add your first course.</p>`;

  const po = { high: 0, medium: 1, low: 2 };
  const list = [...tasks].sort(
    (a, b) => a.done - b.done || (a.due || '9').localeCompare(b.due || '9') || po[a.priority] - po[b.priority]
  );

  if (!courses.length) {
    $('#list').innerHTML = `<div class="empty"><h3>No courses yet</h3><p>Add a course first, then add tasks to it.</p><button class="btn" data-add-course type="button">Add a course</button></div>`;
    return;
  }

  $('#list').innerHTML = list.length
    ? list
        .map((t) => {
          const r = rel(t);
          const files = (t.attachments || []).length
            ? `<div class="files">${t.attachments.map(fileChip).join('')}</div>`
            : '';
          return `<div class="row${t.done ? ' done' : ''}" data-id="${t.id}" style="--h:${t.hue}">
            <button class="chk" data-a="toggle" aria-label="${t.done ? 'Mark as pending' : 'Mark as completed'}: ${esc(t.title)}">${t.done ? CHECK : ''}</button>
            <div class="c-title"><div class="t">${esc(t.title)}</div><div class="sub">${esc(t.type)}${t.notes ? ' · ' + esc(t.notes) : ''}</div>${files}</div>
            <div class="c-course"><span class="tag"><i class="dot"></i>${esc(t.subject)}</span></div>
            <div class="c-due"><div>${isoToDmy(t.due)}</div><div class="rel ${r.cls}">${r.txt}</div></div>
            <div class="c-pri"><span class="badge ${t.priority}">${t.priority[0].toUpperCase() + t.priority.slice(1)}</span></div>
            <div class="c-acts"><button class="lnk" data-a="edit">Edit</button><button class="lnk del" data-a="del">Delete</button></div>
          </div>`;
        })
        .join('')
    : `<div class="empty"><h3>No tasks match</h3><p>Add a task or adjust your active filters.</p><button class="btn" data-a="add">Add a task</button></div>`;
}

['#q', '#fSubject', '#fDeadline'].forEach((s) => $(s).addEventListener('input', fetchTasks));
$('#seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  fStatus = b.dataset.s;
  fetchTasks();
});
$('#courseNav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sub]');
  if (!b) return;
  $('#fSubject').value = b.dataset.sub;
  fetchTasks();
});
$('#navAll').onclick = () => {
  $('#q').value = '';
  $('#fSubject').value = 'all';
  $('#fDeadline').value = 'all';
  fStatus = 'all';
  fetchTasks();
};

$('#list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  if (a === 'add') return openDlg();
  if (a === 'file' || a === 'filedl') {
    return openAttachment(b.dataset.fid, b.dataset.name, b.dataset.mime, a === 'filedl');
  }
  const id = Number(b.closest('.row').dataset.id);
  const t = tasks.find((x) => Number(x.id) === id);
  if (!t) return;

  if (a === 'toggle') {
    const res = await api(`/api/v1/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ done: !t.done }) });
    if (res.ok) await Promise.all([fetchTasks(), fetchAnalytics(), fetchCourses()]);
  } else if (a === 'edit') {
    openDlg(t);
  } else if (a === 'del') {
    const res = await api(`/api/v1/tasks/${id}`, { method: 'DELETE' });
    if (res.status === 204) {
      lastDeleted = { t };
      await Promise.all([fetchTasks(), fetchAnalytics(), fetchCourses()]);
      toast('Task deleted.', true);
    }
  }
});

function toast(m, undoable = false) {
  $('#toastMsg').textContent = m;
  $('#undo').hidden = !undoable;
  $('#toast').style.display = 'flex';
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    $('#toast').style.display = 'none';
  }, 5000);
}

$('#undo').onclick = async () => {
  if (!lastDeleted) return;
  const { title, subject, type, due, priority, notes } = lastDeleted.t;
  lastDeleted = null;
  $('#toast').style.display = 'none';
  const res = await api('/api/v1/tasks', {
    method: 'POST',
    body: JSON.stringify({ title, subject, type, due, priority, notes }),
  });
  if (res.ok) await Promise.all([fetchTasks(), fetchAnalytics(), fetchCourses()]);
};

/* ---------- Task dialog ---------- */
function renderExistingFiles() {
  const files = editTask?.attachments || [];
  $('#existingFiles').innerHTML = files.length
    ? files
        .map(
          (f) =>
            `<div class="ex-file">${fileChip(f)}<button type="button" class="lnk del" data-rm-file="${f.id}">Remove</button></div>`
        )
        .join('')
    : '';
}
$('#existingFiles').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-a]');
  if (open) return openAttachment(open.dataset.fid, open.dataset.name, open.dataset.mime, open.dataset.a === 'filedl');
  const rm = e.target.closest('[data-rm-file]');
  if (!rm || !editTask) return;
  const res = await api(`/api/v1/workflows/attachments/${rm.dataset.rmFile}`, { method: 'DELETE' });
  if (res.status === 204) {
    editTask.attachments = editTask.attachments.filter((f) => Number(f.id) !== Number(rm.dataset.rmFile));
    renderExistingFiles();
    fetchTasks();
  } else {
    $('#taskErr').textContent = await errMsg(res, 'Could not remove the file.');
  }
});

function openDlg(t) {
  if (!courses.length) {
    toast('Add a course first, then you can add tasks to it.', false);
    return openCourseDlg();
  }
  editTask = t ? { ...t, attachments: [...(t.attachments || [])] } : null;
  $('#dlgTitle').textContent = t ? 'Edit task' : ROLE_UI[user.role]?.addTask || 'New task';
  $('#taskErr').textContent = '';
  $('#fTitle').value = t?.title || '';
  $('#fSub').value = t?.subject || ($('#fSubject').value !== 'all' ? $('#fSubject').value : '');
  $('#fType').value = t?.type || ROLE_UI[user.role].types[0];
  $('#fDue').value = t ? isoToDmy(t.due) : '';
  $('#fPri').value = t?.priority || 'medium';
  $('#fNotes').value = t?.notes || '';
  $('#fAttach').value = '';
  renderExistingFiles();
  $('#dlg').showModal();
  $('#fTitle').focus();
}
$('#addBtn').onclick = () => openDlg();
$('#cancel').onclick = () => $('#dlg').close();

// dd/mm/yyyy input with automatic slashes + optional calendar picker
$('#fDue').addEventListener('input', (e) => {
  const d = e.target.value.replace(/\D/g, '').slice(0, 8);
  e.target.value = d.length > 4 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
});
$('#duePickBtn').onclick = () => {
  const pick = $('#fDuePick');
  pick.value = dmyToIso($('#fDue').value) || '';
  if (pick.showPicker) pick.showPicker();
  else pick.click();
};
$('#fDuePick').addEventListener('change', (e) => {
  $('#fDue').value = isoToDmy(e.target.value);
});

$('#taskForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#fTitle').value.trim();
  const subject = $('#fSub').value;
  const due = dmyToIso($('#fDue').value);
  if (!title) return ($('#taskErr').textContent = 'Enter a title for the task.');
  if (!subject) return ($('#taskErr').textContent = 'Choose a course.');
  if (!due) return ($('#taskErr').textContent = 'Enter the due date as dd/mm/yyyy.');

  const payload = {
    title,
    subject,
    type: $('#fType').value,
    due,
    priority: $('#fPri').value,
    notes: $('#fNotes').value.trim(),
  };

  const res = editTask
    ? await api(`/api/v1/tasks/${editTask.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
    : await api('/api/v1/tasks', { method: 'POST', body: JSON.stringify(payload) });
  if (!res.ok) return ($('#taskErr').textContent = await errMsg(res, 'Could not save task.'));

  // Attach each chosen file to THIS task.
  const savedTask = await res.json();
  const failed = [];
  for (const file of Array.from($('#fAttach').files || [])) {
    const fd = new FormData();
    fd.append('file', file);
    const up = await api(`/api/v1/workflows/tasks/${savedTask.id}/attachments`, { method: 'POST', body: fd });
    if (!up.ok) failed.push(`${file.name} (${await errMsg(up, 'upload failed')})`);
  }

  $('#dlg').close();
  await Promise.all([fetchTasks(), fetchAnalytics(), fetchCourses()]);
  if (failed.length) toast(`Task saved, but could not upload: ${failed.join(', ')}`, false);
});

/* =====================================================================
   ADMIN CONSOLE
   ===================================================================== */
const ACTIONS = {
  USER_REGISTERED: 'Registered',
  USER_LOGIN: 'Logged in',
  USER_LOGOUT: 'Logged out',
  ADMIN_ACCESS_REQUESTED: 'Requested admin access',
  ADMIN_REQUEST_APPROVED: 'Approved admin request',
  ADMIN_REQUEST_DENIED: 'Denied admin request',
  USER_ACTIVATED: 'Activated a user',
  USER_DEACTIVATED: 'Deactivated a user',
  COURSE_CREATED: 'Added a course',
  COURSE_DELETED: 'Deleted a course',
  TASK_CREATED: 'Created a task',
  TASK_UPDATED: 'Edited a task',
  TASK_COMPLETED: 'Completed a task',
  TASK_REOPENED: 'Re-opened a task',
  TASK_DELETED: 'Deleted a task',
  FILE_UPLOADED: 'Uploaded a file',
  FILE_DELETED: 'Deleted a file',
  DEADLINE_REMINDER_JOB: 'Ran deadline reminders',
};
const actionLabel = (a) => ACTIONS[a] || a;
const metaText = (m) =>
  Object.entries(m || {})
    .map(([k, v]) => `${k}: ${k === 'due' ? isoToDmy(v) : v}`)
    .join(' · ');
const rolePill = (r) => `<span class="rpill r-${esc(String(r).toLowerCase())}">${esc(roleLabel(r))}</span>`;

const ADMIN_TITLES = {
  overview: ['Overview', 'Platform activity at a glance'],
  users: ['Users', 'Everyone on the platform, their title and activity'],
  requests: ['Admin requests', 'Approve or deny people asking for admin access'],
  logs: ['Audit logs', 'Everything users do on the site'],
  uploads: ['Uploads', 'Files users attached to their tasks'],
};

document.querySelectorAll('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    adminTab = b.dataset.tab;
    logPage = 1;
    renderAdmin();
  })
);
$('#adminRefresh').onclick = () => renderAdmin();

async function adminGet(path) {
  const res = await api(`/api/v1/admin${path}`);
  if (!res.ok) throw new Error(await errMsg(res, 'Request failed'));
  return res.json();
}

async function renderAdmin(silent = false) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === adminTab));
  $('#adminTitle').textContent = ADMIN_TITLES[adminTab][0];
  $('#adminSub').textContent = ADMIN_TITLES[adminTab][1];
  const body = $('#adminBody');
  if (!silent) body.innerHTML = '<p class="loading">Loading…</p>';
  const focusId = document.activeElement?.id;
  try {
    const html = await ({ overview: adminOverview, users: adminUsers, requests: adminRequests, logs: adminLogs, uploads: adminUploads }[adminTab])();
    if (adminTab === document.querySelector('[data-tab].on')?.dataset.tab) body.innerHTML = html;
    if (focusId === 'logQ' && $('#logQ')) {
      const el = $('#logQ');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  } catch (err) {
    body.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

const table = (head, rows, empty) =>
  rows.length
    ? `<div class="tbl-wrap"><table class="tbl"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<div class="empty"><h3>${empty}</h3></div>`;

async function adminOverview() {
  const [{ overview: o }, { logs }] = await Promise.all([adminGet('/overview'), adminGet('/audit-logs?limit=8')]);
  $('#reqBadge').textContent = o.pending_requests;
  const card = (cls, label, v) => `<div class="stat ${cls}"><span>${label}</span><b>${v}</b></div>`;
  const rows = logs.map(
    (l) =>
      `<tr><td>${fmtDateTime(l.created_at)}</td><td>${esc(l.actor_name || 'System')}${l.actor_role ? ' ' + rolePill(l.actor_role) : ''}</td><td>${esc(actionLabel(l.action))}</td><td class="muted">${esc(metaText(l.metadata))}</td></tr>`
  );
  return `<div class="stats admin-stats">
      ${card('blue', 'Students', o.students)}${card('green', 'Instructors', o.instructors)}
      ${card('orange', 'Admins', o.admins)}${card('red', 'Pending admin requests', o.pending_requests)}
    </div>
    <div class="stats admin-stats mt">
      ${card('blue', 'Courses', o.courses)}${card('green', 'Tasks', o.tasks)}${card('orange', 'Uploaded files', o.uploads)}
    </div>
    <section class="panel pad mt"><h2 class="sec-h">Latest activity</h2>
      ${table(['Time', 'User', 'Action', 'Details'], rows, 'No activity yet')}</section>`;
}

async function adminUsers() {
  const { users } = await adminGet('/users');
  const status = (u) =>
    u.account_status === 'pending'
      ? '<span class="st warn">Pending approval</span>'
      : u.account_status === 'denied'
      ? '<span class="st off">Admin request denied</span>'
      : !u.is_active
      ? '<span class="st off">Deactivated</span>'
      : u.online
      ? '<span class="st on">● Online</span>'
      : u.active_sessions > 0
      ? '<span class="st on soft">Logged in</span>'
      : '<span class="st">Offline</span>';
  const rows = users.map(
    (u) => `<tr>
      <td><b>${esc(u.full_name)}</b><div class="muted">${esc(u.email)}</div></td>
      <td>${rolePill(u.role)}</td><td>${status(u)}</td>
      <td>${u.last_login_at ? fmtDateTime(u.last_login_at) : '—'}</td>
      <td>${u.course_count}</td><td>${u.task_count}</td><td>${u.upload_count}</td>
      <td>${
        u.account_status === 'active' && u.id !== user.id
          ? `<button class="lnk${u.is_active ? ' del' : ''}" data-act="toggle-user" data-id="${u.id}" data-active="${u.is_active}">${u.is_active ? 'Deactivate' : 'Activate'}</button>`
          : ''
      }</td></tr>`
  );
  return `<section class="panel pad">${table(['User', 'Title', 'Status', 'Last login', 'Courses', 'Tasks', 'Uploads', ''], rows, 'No users')}</section>`;
}

async function adminRequests() {
  const { requests } = await adminGet('/admin-requests?status=all');
  $('#reqBadge').textContent = requests.filter((r) => r.status === 'pending').length;
  const rows = requests.map(
    (r) => `<tr>
      <td><b>${esc(r.full_name)}</b><div class="muted">${esc(r.email)}</div></td>
      <td>${fmtDateTime(r.created_at)}</td>
      <td>${r.status === 'pending' ? '<span class="st warn">Pending</span>' : r.status === 'approved' ? '<span class="st on">Approved</span>' : '<span class="st off">Denied</span>'}${r.reviewed_by_name ? `<div class="muted">by ${esc(r.reviewed_by_name)}</div>` : ''}</td>
      <td>${
        r.status === 'pending'
          ? `<button class="btn sm" data-act="approve" data-id="${r.id}">Approve</button> <button class="lnk del" data-act="deny" data-id="${r.id}">Deny</button>`
          : ''
      }</td></tr>`
  );
  return `<section class="panel pad">${table(['Requester', 'Requested', 'Status', ''], rows, 'No admin requests')}</section>`;
}

async function adminLogs() {
  const action = $('#logAction')?.value || 'all';
  const q = $('#logQ')?.value || '';
  const params = new URLSearchParams({ page: String(logPage), limit: '25', action, q });
  const { logs, pagination: pg } = await adminGet(`/audit-logs?${params}`);
  const rows = logs.map(
    (l) => `<tr><td>${fmtDateTime(l.created_at)}</td>
      <td>${esc(l.actor_name || 'System')}${l.actor_role ? ' ' + rolePill(l.actor_role) : ''}<div class="muted">${esc(l.actor_email || '')}</div></td>
      <td>${esc(actionLabel(l.action))}</td><td class="muted">${esc(metaText(l.metadata))}</td></tr>`
  );
  return `<section class="panel pad">
    <div class="log-bar">
      <input id="logQ" type="search" placeholder="Search user, action or detail" value="${esc(q)}" aria-label="Search logs">
      <select id="logAction" aria-label="Filter by action"><option value="all">All actions</option>${Object.entries(ACTIONS).map(([k, v]) => `<option value="${k}"${k === action ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>
    </div>
    ${table(['Time', 'User', 'Action', 'Details'], rows, 'No matching activity')}
    <div class="pager"><button class="lnk" data-act="logprev" ${pg.page <= 1 ? 'disabled' : ''}>Previous</button><span>Page ${pg.page} of ${pg.totalPages} · ${pg.total} entries</span><button class="lnk" data-act="lognext" ${pg.page >= pg.totalPages ? 'disabled' : ''}>Next</button></div>
  </section>`;
}

async function adminUploads() {
  const { uploads } = await adminGet('/uploads');
  const rows = uploads.map(
    (f) => `<tr>
      <td><b>${esc(f.file_name)}</b><div class="muted">${fmtSize(f.size_bytes)}</div></td>
      <td>${esc(f.uploader_name)} ${rolePill(f.uploader_role)}<div class="muted">${esc(f.uploader_email)}</div></td>
      <td>${esc(f.task_title)}<div class="muted">${esc(f.course_title)}</div></td>
      <td>${fmtDateTime(f.created_at)}</td>
      <td><button class="lnk" data-act="file" data-fid="${f.id}" data-name="${esc(f.file_name)}" data-mime="${esc(f.mime_type)}">Open</button> <button class="lnk" data-act="filedl" data-fid="${f.id}" data-name="${esc(f.file_name)}" data-mime="${esc(f.mime_type)}">Download</button></td></tr>`
  );
  return `<section class="panel pad">${table(['File', 'Uploaded by', 'Attached to task', 'Uploaded', ''], rows, 'No files uploaded yet')}</section>`;
}

$('#adminBody').addEventListener('input', (e) => {
  if (e.target.id === 'logQ' || e.target.id === 'logAction') {
    logPage = 1;
    clearTimeout(adminBody_t);
    adminBody_t = setTimeout(() => renderAdmin(true), 300);
  }
});
let adminBody_t;

$('#adminBody').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'file' || act === 'filedl') return openAttachment(b.dataset.fid, b.dataset.name, b.dataset.mime, act === 'filedl');
  if (act === 'logprev' || act === 'lognext') {
    logPage += act === 'lognext' ? 1 : -1;
    return renderAdmin(true);
  }
  let res;
  if (act === 'approve' || act === 'deny') {
    res = await api(`/api/v1/admin/admin-requests/${b.dataset.id}/${act}`, { method: 'POST' });
    if (res.ok) toast(act === 'approve' ? 'Admin request approved.' : 'Admin request denied.', false);
  } else if (act === 'toggle-user') {
    res = await api(`/api/v1/admin/users/${b.dataset.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: b.dataset.active !== 'true' }),
    });
  }
  if (res && !res.ok) toast(await errMsg(res, 'Action failed.'), false);
  renderAdmin();
});

/* ---------- Boot ---------- */
const savedUser = load('stm:user', null);
if (savedUser && getTokens()?.accessToken) {
  start(savedUser);
} else {
  show();
}
