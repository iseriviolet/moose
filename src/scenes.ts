import type { Subject } from './contract'

export const woodlandScenes = ['moose', 'fox', 'heron', 'owl', 'hare', 'bear'] as const
export type WoodlandScene = (typeof woodlandScenes)[number]

// Keep the choice on the subject, independent of its name, color and timetable.
// Earlier libraries have no scene. Share out the unused prints first, once on load.
function sceneCounts(subjects: Subject[]) {
  const counts = new Map(woodlandScenes.map((scene) => [scene, 0]))
  for (const { scene } of subjects) {
    if (scene && counts.has(scene)) counts.set(scene, counts.get(scene)! + 1)
  }
  return counts
}

export function nextScene(subjects: Subject[]) {
  return leastUsed(sceneCounts(subjects))
}

function leastUsed(counts: Map<WoodlandScene, number>) {
  return woodlandScenes.reduce((a, b) => counts.get(a)! <= counts.get(b)! ? a : b)
}

export function withScenes(subjects: Subject[]): Subject[] {
  const counts = sceneCounts(subjects)
  return subjects.map((subject) => {
    if (subject.scene && counts.has(subject.scene)) return subject
    const scene = leastUsed(counts)
    counts.set(scene, counts.get(scene)! + 1)
    return { ...subject, scene }
  })
}
