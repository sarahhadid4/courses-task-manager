const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createMockApi, newPage, login, addCourse, startServerAndBrowser } = require('./helpers');

let env;
before(async () => { env = await startServerAndBrowser(); });
after(async () => { await env.close(); });

async function openAs(role, seed) {
  const mock = createMockApi(role, seed);
  const ctx = await newPage(env.browser, mock);
  await login(ctx.page);
  await ctx.page.waitForSelector(role === 'SUPER_ADMIN' ? '#adminApp:not([hidden])' : '#app:not([hidden])');
  await ctx.page.waitForTimeout(150);
  return { mock, ...ctx };
}

describe('Authentication screen', () => {
  it('F1. shows the "Courses Task Manager" title (and not the old name)', async () => {
    const { page, context } = await newPage(env.browser, createMockApi());
    assert.equal(await page.title(), 'Courses Task Manager');
    assert.ok(!(await page.content()).includes('Student Task Manager'));
    assert.match(await page.textContent('.auth-side .logo'), /Courses Task Manager/);
    await context.close();
  });

  it('F2. sign-up offers Student / Instructor / Admin and sends the chosen role', async () => {
    const mock = createMockApi();
    const { page, context } = await newPage(env.browser, mock);
    await page.click('#tabReg');
    assert.equal(await page.locator('input[name=aRole]').count(), 3);
    await page.click('.role-opt:has(input[value=INSTRUCTOR])');
    await page.fill('#aName', 'Dr Instructor');
    await page.fill('#aEmail', 'inst@example.edu');
    await page.fill('#aPass', 'secret12');
    await page.click('#authBtn');
    await page.waitForSelector('#app:not([hidden])');
    assert.equal(mock.state.registered.role, 'INSTRUCTOR');
    await context.close();
  });

  it('F3. an Admin sign-up shows the approval notice and does NOT log the user in', async () => {
    const mock = createMockApi();
    const { page, context } = await newPage(env.browser, mock);
    await page.click('#tabReg');
    await page.click('.role-opt:has(input[value=ADMIN])');
    assert.ok(await page.isVisible('#adminHint'));
    await page.fill('#aName', 'Wannabe Admin');
    await page.fill('#aEmail', 'wannabe@example.edu');
    await page.fill('#aPass', 'secret12');
    await page.click('#authBtn');
    await page.waitForFunction(() => document.querySelector('#authErr').textContent.includes('request was sent'));
    assert.equal(mock.state.registered.role, 'ADMIN');
    assert.ok(await page.isHidden('#app'));
    assert.ok(await page.isVisible('#auth'));
    await context.close();
  });
});

describe('Student dashboard & courses', () => {
  it('F4. a new student starts with NO built-in courses (sidebar, overview, task form)', async () => {
    const { page, context } = await openAs('STUDENT');
    assert.equal(await page.locator('#courseNav .nav-row').count(), 0);
    assert.equal(await page.locator('#courseChart .chart-card').count(), 0);
    assert.match(await page.textContent('#courseChart'), /not added any courses/);
    assert.equal(await page.locator('#fSub option').count(), 1);
    await context.close();
  });

  it('F5. adding a course makes it appear in the sidebar, the overview and the task form', async () => {
    const { page, context } = await openAs('STUDENT');
    await addCourse(page, 'Software Engineering');
    assert.equal(await page.locator('#courseNav .nav-row').count(), 1);
    assert.match(await page.textContent('#courseChart'), /Software Engineering/);
    assert.deepEqual(await page.locator('#fSub option').allTextContents(), ['Choose a course', 'Software Engineering']);
    await context.close();
  });

  it('F6. delete-course button: asks for confirmation, Cancel keeps it, Confirm removes it and its tasks', async () => {
    const { page, context } = await openAs('STUDENT');
    await addCourse(page, 'Databases');
    await page.click('#addBtn');
    await page.fill('#fTitle', 'Lab 1');
    await page.selectOption('#fSub', 'Databases');
    await page.fill('#fDue', '05/12/2026');
    await page.click('#saveTask');
    await page.locator('#list .row').waitFor();

    await page.click('#courseNav .nav-del');
    assert.match(await page.textContent('#delMsg'), /Databases.*1 task/);
    await page.click('#delCancel');
    assert.equal(await page.locator('#courseNav .nav-row').count(), 1);

    await page.click('#courseNav .nav-del');
    await page.click('#delConfirm');
    await page.waitForFunction(() => document.querySelectorAll('#courseNav .nav-row').length === 0);
    assert.equal(await page.locator('#list .row').count(), 0);
    assert.match(await page.textContent('#courseChart'), /not added any courses/);
    await context.close();
  });

  it('F7. a course can also be deleted from its Course Completion card', async () => {
    const { page, context } = await openAs('STUDENT');
    await addCourse(page, 'Networks');
    await page.click('#courseChart .chart-del');
    await page.click('#delConfirm');
    await page.waitForFunction(() => document.querySelectorAll('#courseChart .chart-card').length === 0);
    await context.close();
  });
});

describe('Tasks: dates and attachments', () => {
  it('F8. due dates are typed and shown as dd/mm/yyyy, and sent to the API as ISO', async () => {
    const { page, context, mock } = await openAs('STUDENT');
    await addCourse(page, 'Maths');
    await page.click('#addBtn');
    await page.fill('#fTitle', 'Quiz 3');
    await page.selectOption('#fSub', 'Maths');
    await page.type('#fDue', '05122026');
    assert.equal(await page.inputValue('#fDue'), '05/12/2026');
    await page.click('#saveTask');
    await page.locator('#list .row').waitFor();
    assert.equal(mock.state.posted[0].due, '2026-12-05');
    assert.match(await page.textContent('#list .c-due'), /05\/12\/2026/);
    await context.close();
  });

  it('F9. an impossible date (31/02/2026) is rejected with a dd/mm/yyyy hint', async () => {
    const { page, context, mock } = await openAs('STUDENT');
    await addCourse(page, 'Maths');
    await page.click('#addBtn');
    await page.fill('#fTitle', 'Bad date');
    await page.selectOption('#fSub', 'Maths');
    await page.fill('#fDue', '31/02/2026');
    await page.click('#saveTask');
    assert.match(await page.textContent('#taskErr'), /dd\/mm\/yyyy/);
    assert.equal(mock.state.posted.length, 0);
    await context.close();
  });

  it('F10. a file uploaded with a task is attached to it, shown on the task and downloadable', async () => {
    const { page, context } = await openAs('STUDENT');
    await addCourse(page, 'History');
    await page.click('#addBtn');
    await page.fill('#fTitle', 'Essay');
    await page.selectOption('#fSub', 'History');
    await page.fill('#fDue', '10/12/2026');
    await page.setInputFiles('#fAttach', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello world!') });
    await page.click('#saveTask');
    await page.locator('#list .file-chip').waitFor();
    assert.match(await page.textContent('#list .row'), /notes\.txt/);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#list [data-a="filedl"]')]);
    assert.equal(download.suggestedFilename(), 'notes.txt');
    await context.close();
  });
});

describe('Role-specific interfaces', () => {
  it('F11. instructors get their own theme, labels and task types (lectures, sessions, attendance)', async () => {
    const { page, context } = await openAs('INSTRUCTOR');
    assert.equal(await page.getAttribute('body', 'class'), 'role-instructor');
    assert.equal(await page.textContent('#roleTag'), 'Instructor');
    assert.equal(await page.textContent('#courseH'), 'Courses I teach');
    assert.equal(await page.textContent('#addBtn'), 'New teaching task');
    const types = await page.locator('#fType option').allTextContents();
    for (const t of ['Lecture', 'Online Session', 'Attendance']) assert.ok(types.includes(t), `missing ${t}`);
    assert.equal(await page.locator('#courseNav .nav-row').count(), 0, 'instructor starts with no courses');
    await context.close();
  });

  it('F12. students do NOT get instructor-only task types', async () => {
    const { page, context } = await openAs('STUDENT');
    const types = await page.locator('#fType option').allTextContents();
    assert.deepEqual(types, ['Assignment', 'Project', 'Exam', 'Quiz', 'Other']);
    await context.close();
  });

  it('F13. admins get a separate console with users + titles, requests, audit logs and uploads', async () => {
    const { page, context, mock } = await openAs('SUPER_ADMIN');
    assert.ok(await page.isHidden('#app'));
    await page.click('[data-tab=users]');
    await page.locator('.tbl').waitFor();
    const users = await page.textContent('#adminBody');
    for (const word of ['Student', 'Instructor', 'Admin', 'Online']) assert.match(users, new RegExp(word));

    await page.click('[data-tab=requests]');
    await page.click('[data-act=approve]');
    await page.waitForFunction(() => document.querySelector('#adminBody').textContent.includes('Approved'));
    assert.equal(mock.state.requests[0].status, 'approved');

    await page.click('[data-tab=logs]');
    await page.waitForFunction(() => document.querySelector('#adminBody').textContent.includes('Uploaded a file'));
    assert.match(await page.textContent('#adminBody'), /05\/12\/2026/);

    await page.click('[data-tab=uploads]');
    await page.waitForFunction(() => document.querySelector('#adminBody').textContent.includes('essay.pdf'));
    await context.close();
  });
});

describe('Front-end security', () => {
  it('F14. malicious course/task names are rendered as text and never execute (XSS)', async () => {
    const evil = '<img src=x onerror="window.__xss=1">';
    const { page, context } = await openAs('STUDENT', { courses: [{ id: 1, code: 'X', title: evil, hue: 10, is_shared: false }] });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator('#courseNav img, #courseChart img').count(), 0);
    assert.match(await page.textContent('#courseNav'), /<img src=x/);
    await context.close();
  });

  it('F15. a Content-Security-Policy is set, forbids inline scripts, and the app runs without violations', async () => {
    const { page, context, problems } = await openAs('STUDENT');
    const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
    assert.match(csp, /script-src 'self'/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
    await addCourse(page, 'Security 101');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('F16. logging out returns to the login screen and clears the session', async () => {
    const { page, context } = await openAs('STUDENT');
    await page.click('#logout');
    await page.waitForSelector('#auth:not([hidden])');
    assert.ok(await page.isHidden('#app'));
    assert.equal(await page.evaluate(() => localStorage.getItem('stm:tokens')), 'null');
    await context.close();
  });
});
