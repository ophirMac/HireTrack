/**
 * Labelled emails: what the detector must do with each. Invented, but modelled
 * on the real formats. Add every mistake you find here, then run `npm test`
 * (rules) and `npm run eval` (rules + live AI).
 */
import type { EmailCategory, EmailContent } from '../src/services/job-signals';

export interface Fixture {
  name: string;
  expect: 'track' | 'review' | 'drop';
  category?: EmailCategory;
  company?: string;
  email: EmailContent;
}

const mail = (
  fromName: string,
  fromAddress: string,
  subject: string,
  body: string,
  extra: Partial<EmailContent> = {}
): EmailContent => ({ fromName, fromAddress, subject, bodyText: body, snippet: body.slice(0, 160), labelIds: ['INBOX'], isBulk: false, ...extra });

const promo = { isBulk: true, labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] };
const bulk = { isBulk: true };

export const FIXTURES: Fixture[] = [
  // ── Real applications ──────────────────────────────────────────────────────
  { name: 'greenhouse confirmation', expect: 'track', category: 'application_received', company: 'Nimbus Labs',
    email: mail('Nimbus Labs', 'no-reply@us.greenhouse-mail.io', 'Thank you for applying to Nimbus Labs', 'Hi Dana, Thank you for applying to the Backend Engineer role at Nimbus Labs. Our team will review your application and be in touch if there is a fit.') },
  { name: 'lever confirmation', expect: 'track', category: 'application_received', company: 'Orbital',
    email: mail('Orbital Recruiting', 'no-reply@hire.lever.co', 'Your application to Orbital', 'Hi Dana, we have received your application for Full Stack Developer. Thanks for your interest in joining Orbital.') },
  { name: 'workday confirmation', expect: 'track', category: 'application_received', company: 'Contoso',
    email: mail('Contoso', 'contoso@myworkday.com', 'Application received: R-10233 Data Analyst', 'Dear Dana, Thank you for your interest in Contoso. We received your application for Data Analyst and it is under review.') },
  { name: 'linkedin application sent', expect: 'track', category: 'application_received', company: 'Bluefin',
    email: mail('LinkedIn', 'jobs-noreply@linkedin.com', 'Dana, your application was sent to Bluefin', 'Your application was sent to Bluefin. Product Engineer. Bluefin · Tel Aviv. Applied on March 3, 2026.', bulk) },
  { name: 'indeed application', expect: 'track', category: 'application_received', company: 'Harbor Freightways',
    email: mail('Indeed Apply', 'indeedapply@indeed.com', 'Indeed Application: Support Engineer', 'Application submitted. Your application has been submitted to Harbor Freightways for Support Engineer. Good luck!', bulk) },
  { name: 'direct careers confirmation', expect: 'track', category: 'application_received', company: 'Quillwork',
    email: mail('Quillwork Careers', 'careers@quillwork.io', 'We got your application', 'Hi Dana, thanks for applying to be a Junior Developer at Quillwork. We read every application and will reply within two weeks.') },
  { name: 'interview invite from a person', expect: 'track', category: 'interview', company: 'Paperplane',
    email: mail('Maya Levin', 'maya@paperplane.dev', 'Interview with Paperplane', 'Hi Dana, great speaking with you. We would like to invite you to a technical interview with our team lead next Tuesday. Does 14:00 work? Maya, Talent at Paperplane') },
  { name: 'phone screen scheduling', expect: 'track', category: 'interview', company: 'Kestrel',
    email: mail('Tom Reed', 'tom.reed@kestrel.ai', 'Next steps for your Kestrel application', 'Hi Dana, thanks for applying to Kestrel. I would like to schedule a 30 minute phone screen. Please pick a time that suits you.') },
  { name: 'coding test', expect: 'track', category: 'assessment', company: 'Fernway',
    email: mail('Fernway Hiring Team', 'support@hackerrankforwork.com', 'Fernway invites you to take a coding challenge', 'Hi Dana, As part of your application for Software Engineer at Fernway, please complete the following coding test within 5 days.') },
  { name: 'rejection', expect: 'track', category: 'rejection', company: 'Orbital',
    email: mail('Orbital Recruiting', 'no-reply@hire.lever.co', 'Update on your application', 'Hi Dana, Thank you for your interest in Orbital. After careful consideration we have decided to move forward with other candidates for the Full Stack Developer position.') },
  { name: 'offer', expect: 'track', category: 'offer', company: 'Paperplane',
    email: mail('Maya Levin', 'maya@paperplane.dev', 'Your offer from Paperplane', 'Dana, we are delighted to offer you the position of Software Engineer at Paperplane. The signed offer letter is attached.') },
  { name: 'hebrew confirmation', expect: 'track', category: 'application_received', company: 'אורבן טק',
    email: mail('אורבן טק', 'jobs@comeet-notifications.com', 'תודה על הגשת מועמדות לאורבן טק', 'שלום דנה, תודה על הגשת מועמדות לתפקיד מפתחת תוכנה בחברת אורבן טק. קיבלנו את קורות החיים שלך ונחזור אלייך בהקדם.') },
  { name: 'hebrew interview', expect: 'track', category: 'interview', company: 'אורבן טק',
    email: mail('נועה כהן', 'noa@urbantech.co.il', 'זימון לראיון טכני - אורבן טק', 'היי דנה, נשמח להזמין אותך לראיון טכני באורבן טק ביום שלישי בשעה 10:00.') },
  { name: 'hebrew rejection', expect: 'track', category: 'rejection', company: 'סלע מערכות',
    email: mail('סלע מערכות', 'hr@sela-systems.co.il', 'עדכון לגבי מועמדותך', 'שלום דנה, תודה על ההתעניינות בסלע מערכות. לאחר בחינת מועמדותך החלטנו להתקדם עם מועמדים אחרים.') },

  // ── Ask the user ───────────────────────────────────────────────────────────
  { name: 'personal recruiter outreach', expect: 'review', category: 'recruiter_outreach', company: 'Solstice',
    email: mail('Ben Ortiz', 'ben@solstice.com', 'Backend role at Solstice', 'Hi Dana, I came across your GitHub and think you would be a great fit for our Backend Engineer role at Solstice. Open to a quick chat?') },
  { name: 'employer not named', expect: 'review', category: 'application_received',
    email: mail('Talent Team', 'no-reply@us.greenhouse-mail.io', 'Thank you for applying', 'Hi Dana, thank you for applying. We have received your application and will be in touch.') },

  // ── Job-search noise ───────────────────────────────────────────────────────
  { name: 'linkedin alert', expect: 'drop', email: mail('LinkedIn Job Alerts', 'jobalerts-noreply@linkedin.com', '30+ new jobs for software engineer in Tel Aviv', 'Your job alert for software engineer. Bluefin: Product Engineer. Apply now.', bulk) },
  { name: 'linkedin is hiring', expect: 'drop', email: mail('LinkedIn', 'jobs-listings@linkedin.com', 'Bluefin is hiring a Product Engineer', 'See if you are a good fit. Apply on LinkedIn.', bulk) },
  { name: 'linkedin social', expect: 'drop', email: mail('LinkedIn', 'messages-noreply@linkedin.com', 'You appeared in 9 searches this week', 'See who is looking at your profile.', bulk) },
  { name: 'linkedin congratulate', expect: 'drop', email: mail('LinkedIn', 'notifications-noreply@linkedin.com', 'Congratulate Avi on starting a new position', 'Avi started a new position as Engineer at Contoso.', bulk) },
  { name: 'indeed recommendations', expect: 'drop', email: mail('Indeed', 'alert@indeed.com', '12 new QA Engineer jobs near you', 'Jobs based on your profile. Apply now.', bulk) },
  { name: 'glassdoor digest', expect: 'drop', email: mail('Glassdoor Jobs', 'noreply@glassdoor.com', 'Top jobs for you: Kestrel, Fernway and more', 'New jobs matched to your profile.', bulk) },
  { name: 'hebrew job alert', expect: 'drop', email: mail('AllJobs', 'agent@alljobs.co.il', 'הסוכן החכם מצא 14 משרות חדשות בשבילך', 'משרות חדשות שמתאימות לך. לצפייה לחצו כאן.', bulk) },
  { name: 'auto-apply tool', expect: 'drop', email: mail('AIApply', 'hello@aiapply.co', 'We applied to 14 jobs for you', 'Your AI agent submitted your application to 14 companies.', bulk) },
  { name: 'resume builder', expect: 'drop', email: mail('Teal', 'team@tealhq.com', 'Your resume score is 62', 'Improve your resume to land more interviews.', promo) },
  { name: 'talent community newsletter', expect: 'drop', category: 'job_alert', email: mail('Contoso Careers', 'talent@contoso.com', 'New roles at Contoso picked for you', 'Explore our open positions and join our talent community event.', promo) },
  { name: 'career newsletter', expect: 'drop', category: 'marketing', email: mail('Career Weekly', 'editor@careerweekly.com', 'How to ace your next technical interview', 'Five answers hiring managers love, plus a 20% offer on our interview course.', promo) },
  { name: 'unfinished application nag', expect: 'drop', category: 'job_alert', email: mail('Contoso Careers', 'contoso@myworkday.com', 'Finish your application', 'You started an application for Data Analyst at Contoso but did not submit it. Complete it before the job closes.', bulk) },

  // ── Look-alikes ────────────────────────────────────────────────────────────
  { name: 'credit card application', expect: 'drop', category: 'other_application', email: mail('Harbor Bank', 'service@harborbank.com', 'Your application has been received', 'Thank you for applying for the Harbor Rewards credit card. We are reviewing your application.') },
  { name: 'university application', expect: 'drop', category: 'other_application', email: mail('Admissions Office', 'admissions@northfield.edu', 'Application status update', 'Thank you for applying to the BSc in Mathematics at Northfield University. Your application is complete.') },
  { name: 'visa application', expect: 'drop', category: 'other_application', email: mail('Visa Service', 'noreply@visa-service.gov', 'Your visa application was received', 'Your application reference is 88123. We will email you a decision.') },
  { name: 'rental application', expect: 'drop', category: 'other_application', email: mail('Homely', 'apply@homely.com', 'Your rental application', 'We have received your application for 12 Oak Street. The landlord will reply soon.') },
  { name: 'accelerator application', expect: 'drop', category: 'other_application', email: mail('Launchpad', 'apply@launchpad.vc', 'We received your application', 'Thanks for applying to the Launchpad summer batch with your startup.') },
  { name: 'app store review', expect: 'drop', category: 'not_job', email: mail('App Review', 'no-reply@appreview.com', 'Your application status has changed', 'The status of your app has changed to Waiting for Review.') },
  { name: 'sale offer', expect: 'drop', category: 'marketing', email: mail('Shoply', 'deals@shoply.com', 'Your exclusive offer is waiting', 'An offer just for you: 30% off everything this weekend.', promo) },
  { name: 'podcast interview', expect: 'drop', category: 'marketing', email: mail('DevTalks', 'hi@devtalks.fm', 'New episode: an interview with a staff engineer', 'Listen to our interview about scaling databases.', bulk) },
  { name: 'selling position update', expect: 'drop', category: 'not_job', email: mail('TradeHub', 'alerts@tradehub.com', 'Your position was closed', 'Your position in ACME was closed at 41.20.') },
  { name: 'owner is the hirer', expect: 'drop', category: 'not_job', email: mail('Sam Doe', 'sam.doe@gmail.com', 'Application for the babysitter position', 'Hi Dana, I saw your post and would love to apply for the babysitter job. My resume is attached.') },
  { name: 'verification code', expect: 'drop', email: mail('Contoso', 'contoso@myworkday.com', 'Your verification code', 'Use 551203 to verify your account.') },
  { name: 'receipt', expect: 'drop', email: mail('Railway', 'billing@railway.app', 'Your receipt from Railway', 'You paid $5.00.') },
  { name: 'own sent application', expect: 'drop', email: mail('Dana', 'dana@gmail.com', 'Application for Backend Engineer', 'Hello, please find my resume attached.', { labelIds: ['SENT'] }) },
  { name: 'spam offer', expect: 'drop', email: mail('HR Dept', 'hr@quick-cash.biz', 'Job offer letter: $5000 weekly', 'Congratulations, you are selected.', { labelIds: ['SPAM'] }) },
  { name: 'mass recruiter blast', expect: 'drop', category: 'recruiter_outreach', company: 'StaffPro', email: mail('StaffPro', 'jobs@staffpro.com', 'Exciting opportunity for you', 'Hi, we have several contract roles that may fit your profile. Reply with your resume.', bulk) },
];
