import { eq, inArray } from "drizzle-orm";
import { db, departments, people, trainings, enrollments, feedbacks, certificates, personActivity, type Person } from "@workspace/db";
import { certificateEligible, completedLessonIds, enrollmentEvaluation, metrics, publicPerson, quizAnswerFeedback, safeContent, withoutLegacyMarker, type Content } from "./portal-domain";

export async function portalState(person: Person) {
  // Consistent snapshot across related counters/lists.
  return db.transaction(async tx => {
    const admin = person.role === "admin";
    const allDepartments = await tx.select().from(departments);
    const allPeople = admin
      ? await tx.select().from(people)
      : [person];
    const courses = admin
      ? await tx.select().from(trainings)
      : [];
    const enrollmentFilter = admin
      ? undefined : eq(enrollments.personId, person.id);
    const rows = await tx.select().from(enrollments).where(enrollmentFilter);
    const activity = admin ? await tx.select().from(personActivity)
      : await tx.select().from(personActivity).where(eq(personActivity.personId, person.id));
    const ids = rows.map(e => e.id);
    const allFeedbacks = ids.length ? await tx.select().from(feedbacks).where(inArray(feedbacks.enrollmentId, ids)) : [];
    const allCertificates = ids.length ? await tx.select().from(certificates).where(inArray(certificates.enrollmentId, ids)) : [];
    const related = (enrollmentId: string) => {
      const e = rows.find(e => e.id === enrollmentId)!;
      const owner = allPeople.find(p => p.id === e.personId);
      return {
        trainingId: e.trainingId, departmentId: e.departmentId,
        recipient: owner?.name ?? person.name,
        training: (e.content as Content).title,
        department: allDepartments.find(d => d.id === e.departmentId)?.name ?? "Sem departamento",
      };
    };
    return {
      user: publicPerson(person),
      departments: admin ? allDepartments : allDepartments.filter(d => d.id === person.departmentId),
      people: admin ? allPeople.map(publicPerson) : [],
      activityTotals: (admin ? allPeople.filter(p => p.role === "learner") : [person]).map(p => ({
        personId: p.id,
        activeSeconds: rows.filter(e => e.personId === p.id).reduce((sum, e) => sum + e.activeSeconds, 0)
          + (activity.find(a => a.personId === p.id)?.portalSeconds ?? 0),
      })),
      trainings: courses.map(withoutLegacyMarker),
        enrollments: rows.map(e => {
          const content = e.content as Content;
          const completedLessons = e.completedAt ? e.completedLessons as string[] : completedLessonIds(content, e.lessonProgress as Record<string, import("./portal-domain").LessonProgress>);
          const current = { ...e, completedLessons };
          return {
            ...withoutLegacyMarker(current),
            content: safeContent(content),
            quizFeedback: quizAnswerFeedback(content, e.answers),
            evaluation: enrollmentEvaluation(current),
          };
        }),
      feedbacks: allFeedbacks.map(f => ({ ...f, ...related(f.enrollmentId) })),
      // Certificates whose enrollment does not meet its criteria stay stored but are never listed.
      certificates: allCertificates
        .filter(c => { const e = rows.find(row => row.id === c.enrollmentId); return !!e && certificateEligible(e); })
        .map(c => ({ ...related(c.enrollmentId), ...c })),
       metrics: { ...metrics(rows), departments: admin ? allDepartments.length : 0, people: admin ? allPeople.filter(p => p.role === "learner").length : 0, trainings: courses.filter(c => c.status === "published").length },
      byDepartment: admin ? allDepartments.map(d => ({ id: d.id, name: d.name, ...metrics(rows.filter(e => e.departmentId === d.id)) })) : [],
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
