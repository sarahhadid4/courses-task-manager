# Contributing & Git workflow

## Branching
- `main` is always deployable. **Nobody pushes directly to `main`** (enable branch protection: require a pull request, 1 approval and passing CI checks).
- One short-lived branch per task, named `type/short-description`:
  `feature/admin-requests`, `feature/course-delete`, `fix/date-format`, `test/playwright-flows`, `chore/ci-pipeline`, `docs/readme`.

```bash
git checkout main && git pull
git checkout -b feature/course-delete
# ...work in small steps...
git add -p
git commit -m "feat(courses): add delete-course button with confirmation"
git push -u origin feature/course-delete   # then open a Pull Request
```

## Commits
Small, focused, present-tense, [Conventional Commits](https://www.conventionalcommits.org/):
`feat(scope): ...`, `fix(scope): ...`, `test(scope): ...`, `docs: ...`, `chore(ci): ...`.
Commit your own work under your own name/e-mail (`git config user.name` / `user.email`) so history reflects who did what.

## Pull requests
1. Fill in the PR template (what, how tested, security checklist).
2. CI must be green (backend tests, front-end tests, secret scan).
3. **A teammate reviews and approves** — never merge your own PR unreviewed. Use *squash and merge* or *rebase and merge*.
4. Delete the branch after merging. Merging to `main` automatically deploys (see README → CI/CD).

## Suggested split for a 4-person team (adapt to yours, keep it balanced)
| Area | Example ownership |
|---|---|
| Auth, roles, admin approval, audit logs (`auth.routes`, `admin.routes`) | Member A |
| Courses, tasks, attachments (`courses/tasks/workflows.routes`, storage) | Member B |
| UI: student / instructor / admin interfaces, dates, accessibility (`index.html`, `app.js`, `style.css`) | Member C |
| Security hardening, tests, CI/CD, cloud deployment, README | Member D |

Everyone should also write tests for their own code, review at least two PRs, and be able to explain any line of the project in the oral defense.

## Secrets
Never commit `.env`, tokens, passwords or keys. Use `server/.env.example` as the template and put real values in the hosting dashboard / GitHub *Secrets*. If a secret is ever committed, **rotate it immediately** (removing it from a later commit is not enough).
