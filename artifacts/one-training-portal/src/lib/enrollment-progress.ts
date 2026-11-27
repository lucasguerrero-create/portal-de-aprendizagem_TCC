import type { Enrollment } from '../portalTypes';

export type CourseStatus = 'Concluído' | 'Em andamento' | 'Não iniciado';
export function enrollmentStatus(e: Enrollment): CourseStatus {
  if (e.completedAt) return 'Concluído';
  return e.completedLessons.length || e.answers !== null || e.quizAttempts > 0 || e.quizHistory.length > 0 || e.activeSeconds > 0
    ? 'Em andamento' : 'Não iniciado';
}
export function enrollmentProgress(e: Enrollment) {
  if (e.completedAt) return 100;
  const total = e.content.modules.flatMap(m => m.lessons).length;
  return total ? Math.round(e.completedLessons.length / total * 100) : 0;
}
