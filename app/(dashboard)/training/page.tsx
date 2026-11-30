import { TRAINING_SECTIONS, type TrainingSection } from '@/lib/training-content'
import { getRecruiterTargets } from '@/lib/recruiter-targets'
import { getRedeploymentHireWeight } from '@/lib/redeployment-hire'
import { getContactedFollowupDays } from '@/lib/contacted-settings'
import { recruiterCalculationNotes } from '@/lib/recruiter-calculation-notes'
import { TrainingView } from '@/components/app/TrainingView'

export const dynamic = 'force-dynamic'

// Training: every logged-in user (the dashboard layout requires a session). Content in lib/training-content.ts;
// the Recruiter targets section uses the same notes as the report and the Friday email, from current settings.
export default async function TrainingPage() {
  const [targets, redeployWeight, followupDays] = await Promise.all([
    getRecruiterTargets(), getRedeploymentHireWeight(), getContactedFollowupDays(),
  ])
  const notes = recruiterCalculationNotes(targets, redeployWeight, followupDays)
  const sections: TrainingSection[] = TRAINING_SECTIONS.map((s) => {
    if (s.dynamic !== 'recruiterTargets') return s
    return {
      ...s,
      steps: notes.map((n) => {
        const i = n.indexOf(':')
        return i > 0 && i < 60 ? { title: n.slice(0, i), text: n.slice(i + 1).trim() } : { title: 'Note', text: n }
      }),
    }
  })
  return <TrainingView sections={sections} />
}
