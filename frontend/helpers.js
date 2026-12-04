const { chromium } = require('playwright');
const { createServer } = require('./static-server');

const APP_ORIGIN = 'http://localhost:3000';
const API = 'http://localhost:4000';
const CORS = {
  'access-control-allow-origin': APP_ORIGIN,
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
};

// In-memory stand-in for the REST API so the UI can be tested without a database.
function createMockApi(role = 'STUDENT', seed = {}) {
  const user = { id: 1, full_name: 'Test User', email: 'test@example.edu', role };
  const state = {
    courses: seed.courses || [],
    tasks: [],
    nid: 100,
    posted: [],
    registered: null,
    requests: [{ id: 5, status: 'pending', created_at: new Date().toISOString(), full_name: 'Wannabe Admin', email: 'wannabe@example.edu' }],
    ...seed.state,
  };
  const json = (route, status, body) =>
    route.fulfill({ status, contentType: 'application/json', headers: CORS, body: body === undefined ? '' : JSON.stringify(body) });

  async function handle(route) {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const m = req.method();
    if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });

    if (p.endsWith('/auth/login')) return json(route, 200, { user, accessToken: 'access', refreshToken: 'r'.repeat(16) });
    if (p.endsWith('/auth/logout')) return route.fulfill({ status: 204, headers: CORS });
    if (p.endsWith('/auth/register')) {
      state.registered = JSON.parse(req.postData());
      if (state.registered.role === 'ADMIN') {
        return json(route, 202, { pendingApproval: true, message: 'Your admin request was sent. An existing admin must approve it before you can log in.' });
      }
      return json(route, 201, { user, accessToken: 'access', refreshToken: 'r'.repeat(16) });
    }
    if (p === '/api/v1/courses' && m === 'GET') {
      return json(route, 200, { courses: state.courses.map((c) => ({ ...c, pending_count: state.tasks.filter((t) => t.course_id === c.id && !t.done).length })) });
    }
    if (p === '/api/v1/courses' && m === 'POST') {
      const b = JSON.parse(req.postData());
      const c = { id: state.nid++, code: b.code || 'CRS', title: b.title, hue: 200, is_shared: false };
      state.courses.push(c);
      return json(route, 201, c);
    }
    let mm = p.match(/^\/api\/v1\/courses\/(\d+)$/);
    if (mm && m === 'DELETE') {
      const id = Number(mm[1]);
      state.courses = state.courses.filter((c) => c.id !== id);
      state.tasks = state.tasks.filter((t) => t.course_id !== id);
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (p === '/api/v1/tasks/analytics') {
      return json(route, 200, {
        byCourse: state.courses.map((c) => {
          const ts = state.tasks.filter((t) => t.course_id === c.id);
          return { id: c.id, subject: c.title, hue: c.hue, total: ts.length, completed: ts.filter((t) => t.done).length, overdue: 0 };
        }),
      });
    }
    if (p === '/api/v1/tasks' && m === 'GET') return json(route, 200, { items: state.tasks, pagination: {} });
    if (p === '/api/v1/tasks' && m === 'POST') {
      const b = JSON.parse(req.postData());
      state.posted.push(b);
      const c = state.courses.find((x) => x.title === b.subject);
      const t = { id: state.nid++, title: b.title, course_id: c.id, subject: c.title, hue: c.hue, type: b.type, due: b.due, priority: b.priority, notes: b.notes, done: false, attachments: [] };
      state.tasks.push(t);
      return json(route, 201, t);
    }
    mm = p.match(/^\/api\/v1\/workflows\/tasks\/(\d+)\/attachments$/);
    if (mm && m === 'POST') {
      const t = state.tasks.find((x) => x.id === Number(mm[1]));
      const a = { id: state.nid++, file_name: 'notes.txt', mime_type: 'text/plain', size_bytes: 12 };
      t.attachments.push(a);
      return json(route, 201, a);
    }
    if (/^\/api\/v1\/workflows\/attachments\/\d+\/file$/.test(p)) {
      return route.fulfill({ status: 200, contentType: 'text/plain', headers: CORS, body: 'hello world!' });
    }
    if (p.endsWith('/notifications')) return json(route, 200, { notifications: [] });

    // admin console
    if (p.endsWith('/admin/overview')) return json(route, 200, { overview: { students: 3, instructors: 1, admins: 1, pending_requests: state.requests.filter((r) => r.status === 'pending').length, courses: 5, tasks: 9, uploads: 2 } });
    if (p.endsWith('/admin/audit-logs')) {
      return json(route, 200, { logs: [{ id: 1, action: 'FILE_UPLOADED', metadata: { file: 'a.pdf', due: '2026-12-05' }, created_at: new Date().toISOString(), actor_name: 'Karim', actor_role: 'STUDENT', actor_email: 'k@example.edu' }], pagination: { page: 1, totalPages: 1, total: 1 } });
    }
    if (p.endsWith('/admin/users')) {
      return json(route, 200, { users: [
        { id: 1, full_name: 'Platform Admin', email: 'admin@campusflow.edu', role: 'SUPER_ADMIN', is_active: true, account_status: 'active', online: true, active_sessions: 1, course_count: 0, task_count: 0, upload_count: 0, last_login_at: new Date().toISOString() },
        { id: 2, full_name: 'Karim', email: 'k@example.edu', role: 'STUDENT', is_active: true, account_status: 'active', online: false, active_sessions: 0, course_count: 2, task_count: 3, upload_count: 1, last_login_at: null },
        { id: 3, full_name: 'Prof Samira', email: 's@example.edu', role: 'INSTRUCTOR', is_active: true, account_status: 'active', online: false, active_sessions: 0, course_count: 1, task_count: 1, upload_count: 0, last_login_at: null },
      ] });
    }
    if (p.endsWith('/admin/admin-requests')) return json(route, 200, { requests: state.requests });
    mm = p.match(/\/admin\/admin-requests\/(\d+)\/(approve|deny)$/);
    if (mm && m === 'POST') {
      const r = state.requests.find((x) => x.id === Number(mm[1]));
      r.status = mm[2] === 'approve' ? 'approved' : 'denied';
      return json(route, 200, { id: r.id, status: r.status });
    }
    if (p.endsWith('/admin/uploads')) {
      return json(route, 200, { uploads: [{ id: 9, file_name: 'essay.pdf', mime_type: 'application/pdf', size_bytes: 2048, created_at: new Date().toISOString(), task_id: 4, task_title: 'Essay', course_title: 'English', uploader_name: 'Karim', uploader_email: 'k@example.edu', uploader_role: 'STUDENT' }] });
    }
    return json(route, 404, { error: `unmocked ${m} ${p}` });
  }
  return { state, user, handle };
}

async function newPage(browser, mock) {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (/Content Security Policy|Refused to/i.test(msg.text())) problems.push(`csp: ${msg.text()}`);
  });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(API)) return mock.handle(route);
    if (url.startsWith(APP_ORIGIN)) return route.continue();
    return route.abort(); // external fonts etc. are not needed in tests
  });
  await page.goto(APP_ORIGIN);
  return { page, context, problems };
}

async function login(page) {
  await page.fill('#aEmail', 'test@example.edu');
  await page.fill('#aPass', 'secret12');
  await page.click('#authBtn');
}

async function addCourse(page, title) {
  await page.click('#addCourseBtn');
  await page.fill('#cTitle', title);
  await page.click('#courseSave');
  await page.locator('#courseNav', { hasText: title }).waitFor();
}

async function startServerAndBrowser() {
  const server = createServer();
  await new Promise((resolve) => server.listen(3000, resolve));
  const browser = await chromium.launch();
  return { server, browser, close: async () => { await browser.close(); server.close(); } };
}

module.exports = { createMockApi, newPage, login, addCourse, startServerAndBrowser };
