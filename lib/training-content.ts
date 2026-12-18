// In-app Training (/training). ALL content lives here. Whenever a user-facing feature changes, update this file
// in the same commit. Written from the actual code and UI; plain English for recruiters, second person.

export type TrainingGroup = 'start' | 'pages' | 'process' | 'automatic'

export interface TrainingStep {
  title: string
  text: string
  adminOnly?: boolean
  // Optional link to another section (shown as "More on <section> →")
  link?: string
}

export interface TrainingSection {
  id: string
  title: string
  group: TrainingGroup
  adminOnly?: boolean
  intro: string
  steps: TrainingStep[]
  related: string[]
  // Steps generated at request time from the current settings (see app/(dashboard)/training/page.tsx)
  dynamic?: 'recruiterTargets'
}

export const TRAINING_GROUP_LABELS: Record<TrainingGroup, string> = {
  start: 'Start here',
  pages: 'Pages',
  process: 'Process',
  automatic: 'Automatic',
}

export const TRAINING_SECTIONS: TrainingSection[] = [
  // ── START HERE ──────────────────────────────────────────────────────────────
  {
    id: 'start-here',
    title: 'Your first day',
    group: 'start',
    intro: 'A short tour of what you will do most days. Each step links to the full section.',
    steps: [
      { title: 'Sign in', text: 'Sign in with your company account. The sidebar on the left takes you to every page; Settings only appears for admins.' },
      { title: 'Connect your Gmail', text: 'Open My Profile and click "Connect Gmail". Emails to candidates (scheduling, rejections, proposals) are sent from your own Gmail, so without it TalentOS cannot send them. A yellow banner reminds you until it is connected.', link: 'profile' },
      { title: 'Look around Home', text: 'Home shows what needs your attention today: feedback pending, candidates with no next step, candidates awaiting a response, new applications and today\'s interviews. A "Bulk upload ready to review" card appears when your CVs have been processed.', link: 'home' },
      { title: 'Open one of your positions', text: 'Go to Positions and open a position to see its candidates, their stage, interviews and fit score.', link: 'position-page' },
      { title: 'Add a candidate', text: 'On the position, click "Add Candidate": search an existing candidate, create a new one from a CV, import LinkedIn profile PDFs, or upload several CVs at once. "Find Candidates" suggests people already in TalentOS.', link: 'position-page' },
      { title: 'Move a candidate through stages', text: 'Open the candidate in the position and use Move Stage, or create interviews. Move them to Contacted yourself when you reach out and wait for an answer.', link: 'pipeline-stages' },
      { title: 'Check your results', text: 'Every Friday you get an email with your week\'s wins, where to focus, tips for next week and your month so far vs what is expected at this point. On the first business day of each month you get your final results for the month that closed.', link: 'recruiter-targets' },
    ],
    related: ['home', 'position-page', 'pipeline-stages'],
  },

  // ── PAGES ───────────────────────────────────────────────────────────────────
  {
    id: 'home',
    title: 'Home',
    group: 'pages',
    intro: 'Your daily starting point. Everything here is about open requisitions and active candidates.',
    steps: [
      { title: 'Counters', text: 'Open headcount, active candidates, interviews today, feedback pending and no next step. The last two are highlighted because they need action.' },
      { title: 'Feedback pending', text: 'Interviews from before today without a decision, split into internal panel (screening, technical) and client / hiring manager. The number shows business days waiting.' },
      { title: 'No next step', text: 'Candidates past the first stages who have been 7+ days in their stage with no interview pending a decision and none scheduled, grouped by position. Expand a row to see who. Positions already covered by an offer are left out.' },
      { title: 'Awaiting response', text: 'Candidates in Contacted, waiting for their answer, with the business days waiting (only active candidates on open positions; cancelled, closed, filled or on-hold positions are left out, and so are positions already covered by an offer — hired plus candidates in Offer reach the headcount). Anyone past the follow-up window (5 business days unless an admin changed it) is highlighted in amber with "follow up". You see your own candidates; admins see everyone\'s with the owner.' },
      { title: 'New applications not reviewed', text: 'Partner, referral and direct-apply candidates still in Applied.' },
      { title: 'Starting soon, today\'s interviews and waiting by stage', text: 'Hires starting in the next 7 days, today\'s interviews, and how long current candidates have been waiting in each stage compared with the usual time (amber above usual, red when 50% above).' },
      { title: 'Open positions', text: 'Each open position with headcount, candidates per stage and how old the oldest Pipeline candidate is. Positions whose headcount is already hired show muted at the bottom of their client.' },
      { title: 'Bulk upload ready to review', text: 'When CVs you uploaded finish processing, a card appears linking to the review page. Admins see everyone\'s ready batches.', link: 'bulk-upload' },
    ],
    related: ['pipeline-stages', 'bulk-upload', 'positions'],
  },
  {
    id: 'positions',
    title: 'Positions',
    group: 'pages',
    intro: 'All positions, with their status, headcount and type.',
    steps: [
      { title: 'List and filters', text: 'The list shows each position with its client, status and headcount. Status cards and headcount at the top count requisitions only. Use "New Position" to create one.' },
      { title: 'Status', text: 'A position is Open, On Hold, Filled, Closed or Cancelled. Redeployment and Better match only suggest positions that are Open and not yet fulfilled.' },
      { title: 'Cancelling a position', text: 'Open the position, click Edit and set Status to Cancelled. Recruiters and admins can cancel any position. Pick a reason (Fulfilled from other geo, Taken by another vendor, Budget cut or Other) and add an optional note. The position then shows "Cancelled by <name> on <date> — <reason>", and admins get an email when a recruiter cancels.' },
      { title: 'Reopening a cancelled position', text: 'Only admins can change a cancelled position back to another status.', adminOnly: true },
      { title: 'Requisition vs proactive', text: 'A requisition is an approved opening with headcount. A proactive position is a pipeline built before the requisition exists: no headcount, not counted in reports, and partners or applicants cannot apply to it. You choose the type when you create the position; admins or the lead recruiter can later convert it to a requisition.' },
      { title: 'Headcount and "fulfilled"', text: 'A position is fulfilled when its hired candidates reach the headcount (no headcount counts as 1). Fulfilled positions drop out of Home\'s to-do lists and are not suggested to candidates.' },
      { title: 'Backups', text: 'From a requisition you can create a proactive backup position with the same job description, optionally bringing its active candidates. The original is not changed; both pages link to each other.' },
    ],
    related: ['position-page', 'partners-portals'],
  },
  {
    id: 'position-page',
    title: 'Position page',
    group: 'pages',
    intro: 'Everything about one position: its candidates, how to add more, and suggestions.',
    steps: [
      { title: 'Candidates table', text: 'Each candidate shows stage, interview status, availability to start and fit score. A "Redeploy" badge marks people from the Redeployment pool. A score can also read "Pending score" or "Score unavailable".' },
      { title: 'Add Candidate', text: 'Four tabs: "Search Existing" (someone already in TalentOS), "Create New" (upload a CV and the fields are filled for you), "Import from LinkedIn" (a .zip of LinkedIn profile PDFs) and "Upload CVs" (up to 50 PDF/DOCX CVs processed in the background).', link: 'bulk-upload' },
      { title: 'Find Candidates', text: 'Suggests people already in TalentOS for this position, in one list sorted by real fit score. Redeployment people are highlighted (badge, release date, lime border) but not ranked higher. The best skill matches are scored first; more are scored automatically while results are strong.' },
      { title: 'Score more and unscored candidates', text: 'When automatic scoring stops, use "Score 15 more". Candidates not scored yet appear at the bottom under "Not scored yet (ranked by skill match)" with a dash instead of a score.' },
    ],
    related: ['candidate-in-position', 'fit-score', 'redeployment'],
  },
  {
    id: 'candidate-in-position',
    title: 'Candidate in a position',
    group: 'pages',
    intro: 'The page you open from a position\'s candidates table.',
    steps: [
      { title: 'Profile and availability', text: 'Contact details, source, owner, availability to start (as entered, e.g. "2 weeks") and the CV summary.' },
      { title: 'Fit Score card', text: 'The overall score, the four dimensions, strengths and gaps. "Re-score" recalculates it if something changed. "Pending score" means scoring failed when a portal submission arrived and is being retried; "Score unavailable" means it failed — use Re-score.', link: 'fit-score' },
      { title: 'Better match', text: 'TalentOS checks whether the candidate scores clearly higher on another open position and, if so, the card shows "Better match" with that score and a button to add them there. The check runs automatically only for active candidates in Applied, Contacted or Screening whose score here is below 80 (admins can change this); it runs once and is redone only when the candidate\'s profile or CV, their score or the open positions change. For everyone else, use the small "Check for a better match" link.' },
      { title: 'LinkedIn export warning', text: 'If the CV is a LinkedIn profile export, an amber note says it usually misses detail. Ask the candidate for a full CV; the warning does not change the score.' },
      { title: 'Move Stage', text: 'Pick the next stage or a final state (Hired, On Hold, Dropped, Rejected). When closing a candidate from Applied or Contacted you can pick "No response" or "Not interested" as the reason.', link: 'pipeline-stages' },
      { title: 'Interviews', text: 'Add an interview for a stage, send the scheduling email, record feedback and the decision. To reschedule, edit the interview\'s date. "Cancel Interview" keeps it on record, but a cancelled interview does not count as a round.' },
      { title: 'Stage history', text: 'Every stage move with who made it, when and the notes — including automatic moves such as "Auto: email sent to candidate".' },
      { title: 'Tenarai CV', text: '"Tenarai CV" builds the branded, anonymized CV from the candidate\'s FULL original CV (all pages), keeping every role with its client, dates and employment type (e.g. Part-time), up to 8 bullets per role, key highlights / projects, education, certifications, publications and languages with their levels. Nothing is invented: anything whose key terms are not in the original is dropped. Above the preview you see a Completeness check (only in TalentOS, never in the CV): roles, bullets and sections in the original vs the CV, every dropped item with the reason, and any role missing a title or start date — check it before sending. Every role keeps its own title and dates (MM/YYYY – Present for current roles), even when several roles share a title. The CV may run to 3 pages. Skills are grouped in categories that fit the role, and only those that show the position\'s core skills (starred in JD Intelligence) are highlighted; next to the button you see how many core skills are marked. The result is cached, so opening it again is instant. If the full generation fails, the CV is built from the parsed profile and a note above the preview says so. If the experience section can\'t be built at all, you see the reason with "Retry" and "Generate without experience" (which shows "Detailed experience available upon request.").' },
    ],
    related: ['fit-score', 'pipeline-stages', 'profile'],
  },
  {
    id: 'candidates',
    title: 'Candidates',
    group: 'pages',
    intro: 'Your whole talent pool, across positions.',
    steps: [
      { title: 'Search and filter', text: 'Search by name and filter by status, source and country. The Source column shows who brought the candidate; Redeployment people carry the "Redeploy" badge.' },
      { title: 'Detail page', text: 'The candidate\'s profile, all positions they are in, and for Redeployment people a Redeployment card with their release date.' },
      { title: 'New Candidate, editing and duplicates', text: '"New Candidate" needs an email or a LinkedIn profile URL. If someone with the same email or LinkedIn exists, TalentOS stops and shows them; a possible duplicate (same name and phone or country) is shown so you can decide.' },
      { title: 'Upload CVs and LinkedIn import', text: '"Upload CVs" adds CVs to the talent pool without a position; "Import from LinkedIn" imports a .zip of profile PDFs. "Bulk uploads" lists your batches.', link: 'bulk-upload' },
    ],
    related: ['bulk-upload', 'candidate-in-position'],
  },
  {
    id: 'bulk-upload',
    title: 'Bulk CV upload',
    group: 'pages',
    intro: 'Upload many CVs at once and review them before they enter a pipeline.',
    steps: [
      { title: 'Where to start', text: 'From a position: Add Candidate → "Upload CVs" (the batch is for that position). From Candidates: "Upload CVs" (talent pool only).' },
      { title: 'Limits', text: 'PDF or DOCX, up to 50 files per batch, 10 MB each. The same file twice in one batch is skipped.' },
      { title: 'Background processing', text: 'You can leave the page. Each CV is read, matched against existing candidates and, for a position batch, scored. Home and the position page show progress and a "ready to review" card.' },
      { title: 'Review page', text: 'Rows are sorted by fit score; in a position batch, candidates at or above the preselect score are already ticked. Possible duplicates need "Same person" or "Different person". "Missing contact" rows need an email or LinkedIn URL before they continue. Use "Retry failed" for errors.' },
      { title: 'Add selected to pipeline', text: 'Adds the ticked candidates to the position at Applied, owned by you. Existing candidates are linked, never overwritten.' },
    ],
    related: ['position-page', 'candidates'],
  },
  {
    id: 'redeployment',
    title: 'Redeployment',
    group: 'pages',
    intro: 'People from our delivery centers who were released recently or are about to be, and can be rehired.',
    steps: [
      { title: 'Who appears and why', text: 'People flagged for rehire whose last working day (LWD) is within the release window (released up to 90 days ago or releasing in the next 60, unless an admin changed it). If someone also has an active roster entry, they are left out.' },
      { title: 'The People list', text: 'Filter by status, timing (releasing soon / released), skill and "needs decision". The LWD chip reads "Releases in Nd" or "Released Nd ago". "Roster CV" opens their CV from the roster.' },
      { title: 'Same or different person', text: 'When a roster person looks like an existing candidate, choose "Same person" (link them) or "Different person" (create a new candidate).' },
      { title: 'Add to position', text: '"Add to position…" lists only positions that can take them: open, not fulfilled and not already linked.' },
      { title: 'Matches tab', text: 'Suggested positions per person, by position (default) or by person. Tick several people and use "Add selected to position" (TalentOS positions) or "Propose selected by email" (global opportunities): one email from your Gmail with each person\'s roster CV attached. "Dismiss" hides a match for that person.' },
      { title: 'Exclusions and reactivation', text: 'Exclude a person from matching, or exclude a position for everyone. The Exclusions view lists them with "Reactivate". A person is reactivated automatically when the roster shows a new LWD.' },
      { title: 'Sync', text: 'The roster syncs every morning automatically; admins can also click "Sync now".', adminOnly: true, link: 'automatic' },
    ],
    related: ['opportunities', 'fit-score', 'automatic'],
  },
  {
    id: 'opportunities',
    title: 'Opportunities',
    group: 'pages',
    intro: 'Company-wide open positions outside TalentOS, used to find matches for Redeployment people.',
    steps: [
      { title: 'Import the report', text: 'Use "Import open positions report" with the daily .xlsx (sheet "Base Data"). Matching against the Redeployment pool starts automatically.' },
      { title: 'What is kept', text: 'Open requisitions in the US that are remote, hybrid or with no work mode, plus Canada and Poland (admins can change the extra locations).' },
      { title: 'What is discarded', text: 'Offshore, LATAM, US work-from-office, other locations, closed or lost requisitions, and positions whose headcount is already covered by offers or people yet to join. Discarded rows are only counted, never stored.' },
      { title: 'Grouped view', text: 'Requisitions with the same role, account, location, work mode and mandatory skills are grouped into one opportunity. Filter by location, work mode and skill.' },
    ],
    related: ['redeployment'],
  },
  {
    id: 'reports',
    title: 'Reports',
    group: 'pages',
    intro: 'Organization-wide numbers plus three detailed reports.',
    steps: [
      { title: 'Reports page', text: 'Lead time, candidate funnel, time to reach each stage and time in each stage, all requisitions together. Contacted is counted with Applied.' },
      { title: 'Account Status', text: 'Per client: open positions, candidates by stage with their next interview, funnel and stage times.' },
      { title: 'Pipeline Report', text: 'The pipeline per position (Contacted counted inside "Pipeline"), recent decisions and interviews. The same report can be emailed on a schedule.', link: 'automatic' },
      { title: 'Recruiter Performance', text: 'Each recruiter\'s month: Qualified, Time to submission (1st submission and shortlist), Tech quality, Closures, the weighted Achievement, plus informational Outreach columns. Admins can preview and send the Friday email from here.', adminOnly: true, link: 'recruiter-targets' },
    ],
    related: ['recruiter-targets', 'pipeline-stages'],
  },
  {
    id: 'settings',
    title: 'Settings',
    group: 'pages',
    adminOnly: true,
    intro: 'Global configuration. Only admins see this page.',
    steps: [
      { title: 'General', text: 'Fit score minimums for partner and direct submissions, Better match thresholds, bulk upload preselect score, Find Candidates auto-scoring, interview durations, follow-up days for Contacted.', adminOnly: true },
      { title: 'Recruiter targets', text: 'Monthly targets, SLA days, tech quality threshold, closures target and stretch, the four achievement weights (saved together, must sum 100) and the weekly results email on/off.', adminOnly: true, link: 'recruiter-targets' },
      { title: 'Redeployment and matching', text: 'Roster sheet, CV folder, rehire values, release window, date format, extra opportunity locations, matches per person, minimum match score, digest recipients, Redeployment hire weight.', adminOnly: true },
      { title: 'Users and Email Templates', text: 'Manage users and roles, and edit system email templates, including the Redeployment proposal template.', adminOnly: true },
      { title: 'AI Usage', text: 'Estimated AI cost for the last 30 days, by day and by feature (scoring, Find Candidates, Redeployment matching, CV parsing…), with call counts and tokens.', adminOnly: true },
    ],
    related: ['recruiter-targets', 'automatic'],
  },
  {
    id: 'profile',
    title: 'My Profile',
    group: 'pages',
    intro: 'Your account and email setup.',
    steps: [
      { title: 'Connect Gmail', text: 'Click "Connect Gmail". Candidate emails and Redeployment proposals are sent from your Gmail, so they land in your Sent folder and replies come to you.' },
      { title: 'If it is not connected or expired', text: 'Sending fails with a message asking you to connect or reconnect. For Redeployment proposals you can still use "Open in Gmail", download the CVs and then "I sent it — mark as proposed".' },
      { title: 'Your templates and time zone', text: 'Edit your own scheduling, rejection and advance email templates, and your time zone for interview slots.' },
    ],
    related: ['automatic', 'redeployment'],
  },

  // ── PROCESS ─────────────────────────────────────────────────────────────────
  {
    id: 'pipeline-stages',
    title: 'Pipeline stages',
    group: 'process',
    intro: 'How a candidate moves from first contact to hire.',
    steps: [
      { title: 'The stages', text: 'Applied → Contacted → Screening → Technical Interview → Manager Interview → Client Interview → Offer → Hired.' },
      { title: 'Contacted is optional', text: 'Use it when you reach out and wait for interest. You can go straight from Applied to Screening; partner, referral and direct-apply candidates arrive at Applied because they already showed interest.' },
      { title: 'Moving to Contacted', text: 'Contacted is set manually: move the candidate when you reach out (email, LinkedIn, WhatsApp) and wait for their answer. Scheduling and rejection emails never move a candidate to Contacted — someone being scheduled already showed interest. Older moves marked "Auto: email sent to candidate" stay in the history.' },
      { title: 'Final states', text: 'Hired (needs the expected start date), On Hold, Dropped and Rejected. Closing from Applied or Contacted lets you pick "No response" or "Not interested".' },
      { title: 'Positions covered by an offer', text: 'When hired candidates plus active candidates in Offer reach a position\'s headcount, the position is treated as covered: tips, Awaiting response, No next step, Better match and Redeployment suggestions leave it out, and the weekly email gives one tip to close or put on hold its other active candidates. Its status, reports and metrics do not change, and you can still add candidates manually. If the offer falls through, it comes back everywhere automatically.' },
      { title: 'Where Contacted counts', text: 'Reports and Account Status count Contacted together with Applied ("Pipeline"). Home lists Contacted candidates under Awaiting response.', link: 'home' },
    ],
    related: ['candidate-in-position', 'recruiter-targets'],
  },
  {
    id: 'fit-score',
    title: 'Fit score explained',
    group: 'process',
    intro: 'How TalentOS scores a candidate against a position.',
    steps: [
      { title: 'What it reads', text: 'The candidate profile, the work history and the full text of the CV (all pages), against the position\'s job description and skills. A CV in Spanish, Portuguese or English scores the same.' },
      { title: 'The four dimensions', text: 'Technical fit 40%, Seniority 25%, Domain 20%, Communication 15%. The overall score is their weighted average. About 60 is a decent match, 80+ is strong.' },
      { title: 'Communication fit', text: 'Uses only explicit evidence of English: a stated level, work with English-speaking clients or teams, screening notes. With no evidence it is neutral and says "No evidence of English level" — not a penalty.' },
      { title: 'LinkedIn exports', text: 'LinkedIn profile PDFs usually miss detail, so they often score lower. Ask for a full CV.' },
      { title: 'Reused vs recalculated', text: 'The same candidate, CV and position always give the same score, reused everywhere without recalculating. A new score is calculated when the CV, profile, job description or scoring rules change. "Re-score" checks this for you.' },
      { title: 'When scoring fails', text: 'A failed score is never shown as 0: you see "Score unavailable" (use Re-score) or "Pending score" for portal submissions being retried.' },
    ],
    related: ['candidate-in-position', 'partners-portals'],
  },
  {
    id: 'recruiter-targets',
    title: 'Recruiter targets',
    group: 'process',
    intro: 'How your monthly results are calculated. These notes use the current settings. The Friday email compares each metric with what is expected so far; the month-close email has the final achievement.',
    dynamic: 'recruiterTargets',
    steps: [],
    related: ['reports', 'pipeline-stages', 'automatic'],
  },
  {
    id: 'partners-portals',
    title: 'Partners & portals',
    group: 'process',
    intro: 'How candidates arrive from partners, referrers and direct applications.',
    steps: [
      { title: 'How submissions arrive', text: 'Partners (vendors) and referrers use their own portal link; applicants use the position\'s apply link. Each submission needs a CV and an email, and lands at Applied. Proactive positions are not offered.' },
      { title: 'Automatic checks', text: 'Duplicates, location, the minimum fit score (partner/referral and direct have their own minimums, per position or global) and compensation vs budget. A rejected submission is explained to the submitter.' },
      { title: 'Pending score', text: 'If scoring fails, the submission is kept as "Pending score" and retried in the background. The minimum score is applied once a real score exists; a candidate below it is then moved to Rejected, not deleted.' },
      { title: 'What partners see', text: 'Their assigned open positions, their own submissions and how those are progressing. They never see Redeployment data or other partners\' candidates.' },
    ],
    related: ['fit-score', 'home'],
  },

  // ── AUTOMATIC ───────────────────────────────────────────────────────────────
  {
    id: 'automatic',
    title: 'Behind the scenes',
    group: 'automatic',
    intro: 'What TalentOS does on its own. Times are Montevideo time.',
    steps: [
      { title: 'Roster sync — daily 06:30', text: 'Reads the HR roster and CV folder, adds or updates Redeployment people and removes those no longer eligible. Matching runs afterwards when something changed.' },
      { title: 'Matching', text: 'Scores Redeployment people against open TalentOS positions and global opportunities after each sync, each opportunities import and when positions change. Unchanged pairs are skipped; large re-scorings are spread over several runs.' },
      { title: 'Monday digest — 08:00', text: 'A summary of the Redeployment pool and the best matches, sent only to the recipients admins configured.', adminOnly: true },
      { title: 'Position updates — daily 08:00', text: 'Per-position update emails on the days set on each position, and positions whose hires have started are closed automatically.' },
      { title: 'Pipeline report email', text: 'Sent when admins enable it, to their recipients, on the cadence and time set in Settings (daily, weekly or custom).', adminOnly: true },
      { title: 'Friday results email — 17:00', text: 'Each recruiter with activity this month gets their own week: wins vs last week, where to focus, tips for next week based on your own positions and candidates, and your month so far compared with what is expected at this point (On track / Close / Focus area). Admins get a copy in BCC. Nobody sees another recruiter\'s numbers.', link: 'recruiter-targets' },
      { title: 'Month-close email — first business day, 09:00', text: 'Your final achievement for the month that just closed, each metric vs target, the comparison with the month before, the month\'s highlights and 2–3 focus points for the new month. Sent to recruiters with activity in that month; admins in BCC.', link: 'recruiter-targets' },
      { title: 'Background scoring and bulk uploads', text: 'Bulk uploads are processed a few at a time as soon as you upload. New candidates in a position are scored in the background; failed portal scores are retried after 1, 5 and 15 minutes.' },
      { title: 'Which account sends', text: 'Candidate emails and proposals go from your Gmail. Reports, digests and notifications go from the system account.' },
    ],
    related: ['redeployment', 'recruiter-targets', 'profile'],
  },
]

export function findTrainingSection(id: string): TrainingSection | undefined {
  return TRAINING_SECTIONS.find((s) => s.id === id)
}
