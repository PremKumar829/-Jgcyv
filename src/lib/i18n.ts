import type { LanguageCode } from '../types';

export interface BotStrings {
  greetingTitle: string;
  greetingBody: string;
  menuClaim: string;
  menuStatus: string;
  menuProfile: string;
  menuWallet: string;
  menuLanguage: string;
  menuHelp: string;
  signInPrompt: string;
  noActiveTasks: string;
  claimNow: string;
  claiming: string;
  taskClaimedTitle: string;
  queueLabel: string;
  rewardLabel: string;
  expiresInLabel: string;
  expiredTitle: string;
  expiredBody: string;
  retryBtn: string;
  otpPrompt: string;
  signedLinkPrompt: string;
  verifyBtn: string;
  verifying: string;
  submittedMsg: string;
  walletSummaryTitle: string;
  pendingLabel: string;
  approvedLabel: string;
  completedLabel: string;
  profileTitle: string;
  languageTitle: string;
  languageDesc: string;
  helpTitle: string;
  helpBody: string;
  complianceNote: string;
  statusEmpty: string;
  composerPlaceholder: string;
}

const en: BotStrings = {
  greetingTitle: 'TaskDesk Assistant',
  greetingBody:
    'Welcome! Claim verified micro-tasks from the queue, complete the sandboxed check before the timer ends, and earn ₹5 per approved task directly in your wallet ledger.',
  menuClaim: 'Claim Task',
  menuStatus: 'Status',
  menuProfile: 'Profile',
  menuWallet: 'Wallet',
  menuLanguage: 'Language',
  menuHelp: 'Help & Support',
  signInPrompt: 'Sign in with Google to claim tasks, run sandbox verification, and track your ₹5 rewards.',
  noActiveTasks: 'All tasks in the queue are currently paused or full. Check back shortly or ask an admin to publish tasks.',
  claimNow: 'Claim Task',
  claiming: 'Claiming...',
  taskClaimedTitle: 'Task Assigned',
  queueLabel: 'Queue Position',
  rewardLabel: 'Reward',
  expiresInLabel: 'Time Left',
  expiredTitle: 'Verification Window Expired',
  expiredBody: 'The countdown reached zero before verification completed. Request a fresh sandbox challenge to retry.',
  retryBtn: 'Retry Verification',
  otpPrompt: 'Enter the 6-digit sandbox OTP generated below to confirm this task.',
  signedLinkPrompt: 'Review the HMAC-signed sandbox token below and click verify to submit your proof.',
  verifyBtn: 'Verify & Submit',
  verifying: 'Verifying...',
  submittedMsg: 'Verification accepted. Your submission is now queued for admin review.',
  walletSummaryTitle: 'Wallet Snapshot',
  pendingLabel: 'Pending Review',
  approvedLabel: 'Approved Balance',
  completedLabel: 'Tasks Approved',
  profileTitle: 'Account Profile',
  languageTitle: 'Select Language',
  languageDesc: 'Switch bot card messages between English and Hinglish.',
  helpTitle: 'Help & Support',
  helpBody: 'Need help with an expired verification window or payout status? Contact your workspace admin and quote your Task ID or withdrawal reference.',
  complianceNote: 'Sandboxed verification uses internal time-limited tokens only. Never enter third-party passwords here.',
  statusEmpty: 'You have no task submissions yet. Tap Claim Task to start.',
  composerPlaceholder: 'Type /claim, /status, /wallet, /profile, /lang, or /help',
};

const hi: BotStrings = {
  greetingTitle: 'TaskDesk Sahayak',
  greetingBody:
    'Namaste! Queue se micro-task claim karein, timer khatam hone se pehle sandbox verification complete karein, aur har approved task par ₹5 seedha wallet ledger mein payein.',
  menuClaim: 'Claim Task',
  menuStatus: 'Status',
  menuProfile: 'Profile',
  menuWallet: 'Wallet',
  menuLanguage: 'Language',
  menuHelp: 'Help & Support',
  signInPrompt: 'Task claim karne, sandbox verify karne, aur ₹5 reward track karne ke liye Google se sign in karein.',
  noActiveTasks: 'Abhi koi active task queue mein available nahi hai. Kripya thodi der baad check karein.',
  claimNow: 'Task Claim Karein',
  claiming: 'Claim ho raha hai...',
  taskClaimedTitle: 'Task Assign Ho Gaya',
  queueLabel: 'Queue Position',
  rewardLabel: 'Inaam (Reward)',
  expiresInLabel: 'Bacha Samay',
  expiredTitle: 'Verification Samay Samapt',
  expiredBody: 'Timer zero ho gaya tha isliye yeh challenge expire ho gaya. Retry dabakar naya sandbox code lein.',
  retryBtn: 'Dobara Try Karein',
  otpPrompt: 'Niche diya gaya 6-digit sandbox OTP enter karke task verify karein.',
  signedLinkPrompt: 'Niche diye gaye signed sandbox link/token ko verify karke proof submit karein.',
  verifyBtn: 'Verify aur Submit Karein',
  verifying: 'Verify ho raha hai...',
  submittedMsg: 'Verification safal raha! Aapka task admin review queue mein bhej diya gaya hai.',
  walletSummaryTitle: 'Wallet Jankari',
  pendingLabel: 'Pending Review',
  approvedLabel: 'Approved Balance',
  completedLabel: 'Approved Tasks',
  profileTitle: 'Aapki Profile',
  languageTitle: 'Bhasha Chunein',
  languageDesc: 'Bot card messages ko English ya Hinglish mein badlein.',
  helpTitle: 'Help & Support',
  helpBody: 'Kisi expired task ya payout ke baare mein madad chahiye? Admin se sampark karein aur apna Task ID share karein.',
  complianceNote: 'Yeh sandbox verification sirf internal timed tokens use karta hai. Kisi external account ka password kabhi na daalein.',
  statusEmpty: 'Abhi tak aapka koi task submission nahi hai. Shuru karne ke liye Claim Task dabayein.',
  composerPlaceholder: '/claim, /status, /wallet, /profile, /lang, ya /help likhein',
};

export function getStrings(lang: LanguageCode): BotStrings {
  return lang === 'hi' ? hi : en;
}

export function formatINR(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return '00:00';
  const totalSeconds = Math.ceil(msRemaining / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
