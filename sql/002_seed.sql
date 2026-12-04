-- Roles only. No demo courses or tasks: users add their own courses.
INSERT INTO roles (name, description) VALUES
  ('SUPER_ADMIN', 'System administration, user oversight, admin approvals, and audit logs'),
  ('INSTRUCTOR', 'Course setup, lectures, online sessions, assignments, and attendance tracking'),
  ('STUDENT', 'Personal course creation, coursework task tracking, attachments, and notifications')
ON CONFLICT (name) DO NOTHING;
