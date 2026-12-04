// Each role manages a different kind of work.
const TASK_TYPES = {
  STUDENT: ['Assignment', 'Project', 'Exam', 'Quiz', 'Other'],
  INSTRUCTOR: ['Lecture', 'Online Session', 'Assignment', 'Project', 'Exam', 'Quiz', 'Attendance', 'Grading', 'Other'],
};
const ALL_TASK_TYPES = [...new Set([...TASK_TYPES.STUDENT, ...TASK_TYPES.INSTRUCTOR])];

module.exports = { TASK_TYPES, ALL_TASK_TYPES };
