import {
  addAdminTask,
  cancelActiveClaim,
  claimNextTask,
  formatRemaining,
  getActiveClaim,
  getBotStats,
  getLatestUserSubmission,
  getOrCreateBotUser,
  getPendingSubmissions,
  getUserWalletSummary,
  listAllTasks,
  requestWithdrawal,
  reviewSubmission,
  setUserUpi,
  submitOtpVerification,
  toggleUserLang,
  type ActiveClaim,
  type BotLang,
  type BotUserProfile,
} from './botEngine.ts';
import {
  answerCallbackQuery,
  editChatMessage,
  isAuthorizedTelegramAdmin,
  sendChatMessage,
  sendGroupMessage,
  type TelegramInlineButton,
} from './telegram.ts';

export interface BackupMetaSnapshot {
  exportedAt: string;
  exportedBy: string;
  counts: Record<string, number>;
}

interface TelegramUpdateContext {
  adminEmailCount: number;
  getLatestBackup: () => BackupMetaSnapshot | null;
}

function getMenuKeyboard(lang: BotLang): string[][] {
  if (lang === 'hi') {
    return [
      ['📋 Claim Task', '⏱ Status'],
      ['👤 Profile', '💰 Wallet'],
      ['🌐 Language', '❓ Help'],
    ];
  }
  return [
    ['📋 Claim Task', '⏱ Status'],
    ['👤 Profile', '💰 Wallet'],
    ['🌐 Language', '❓ Help'],
  ];
}

function buildClaimCard(claim: ActiveClaim, lang: BotLang, alreadyActive: boolean): {
  text: string;
  buttons: TelegramInlineButton[][];
} {
  const remaining = formatRemaining(claim.expiresAt - Date.now());
  const attemptsLeft = Math.max(0, claim.maxAttempts - claim.attempts);

  const lines =
    lang === 'hi'
      ? [
          alreadyActive ? 'Aapka ek task already active hai:' : '✅ Task Assign Ho Gaya!',
          '',
          `Task ID: ${claim.taskId}`,
          `Submission: ${claim.submissionId}`,
          `Queue Position: #${claim.queuePosition}`,
          `Reward: ₹${claim.rewardInr}`,
          `Timer: ${remaining}`,
          `Title: ${claim.taskTitle}`,
          `Kaam: ${claim.taskInstructions}`,
          '',
          `Sandbox Check Code: ${claim.otpPreview}`,
          `Attempts left: ${attemptsLeft}/${claim.maxAttempts}`,
          '',
          'Complete karne ke liye yeh 6-digit code seedha reply mein bhejo (ya /verify ' + claim.otpPreview + ').',
          'Note: Kabhi apna real password, Gmail ya personal OTP share mat karo.',
        ]
      : [
          alreadyActive ? 'You already have an active task assigned:' : '✅ Task Assigned!',
          '',
          `Task ID: ${claim.taskId}`,
          `Submission: ${claim.submissionId}`,
          `Queue Position: #${claim.queuePosition}`,
          `Reward: ₹${claim.rewardInr}`,
          `Timer: ${remaining}`,
          `Title: ${claim.taskTitle}`,
          `Instructions: ${claim.taskInstructions}`,
          '',
          `Sandbox Check Code: ${claim.otpPreview}`,
          `Attempts left: ${attemptsLeft}/${claim.maxAttempts}`,
          '',
          `Reply with the 6-digit code to submit (or /verify ${claim.otpPreview}).`,
          'Note: Never share real passwords, emails, or personal OTPs.',
        ];

  return {
    text: lines.join('\n'),
    buttons: [
      [
        { text: '🔄 Refresh Timer', callback_data: 'task:refresh' },
        { text: '✅ Verify Guide', callback_data: 'task:verify_hint' },
      ],
      [{ text: '❌ Cancel Task', callback_data: 'task:cancel' }],
    ],
  };
}

function buildWalletText(user: BotUserProfile): string {
  const w = getUserWalletSummary(user.userId);
  const upiText = user.upiId || (user.lang === 'hi' ? 'Not set' : 'Not set');
  const lines =
    user.lang === 'hi'
      ? [
          '💰 Aapka TaskDesk Wallet',
          '',
          `Approved Balance: ₹${w.approvedBalance}`,
          `Pending Review: ₹${w.pendingReview} (${w.pendingCount} task)`,
          `Total Withdrawn: ₹${w.totalWithdrawn}`,
          `Saved UPI ID: ${upiText}`,
          '',
          'UPI save karne ke liye: /upi yourname@okaxis',
          'Withdrawal request (min ₹10): /withdraw 10',
        ]
      : [
          '💰 Your TaskDesk Wallet',
          '',
          `Approved Balance: ₹${w.approvedBalance}`,
          `Pending Review: ₹${w.pendingReview} (${w.pendingCount} task)`,
          `Total Withdrawn: ₹${w.totalWithdrawn}`,
          `Saved UPI ID: ${upiText}`,
          '',
          'Save UPI ID: /upi yourname@okaxis',
          'Request payout (min ₹10): /withdraw 10',
        ];

  if (w.recentLedger.length > 0) {
    lines.push('', 'Recent Ledger:');
    for (const entry of w.recentLedger.slice(0, 4)) {
      const sign = entry.type === 'withdrawal_hold' || entry.type === 'withdrawal_paid' ? '-' : '+';
      lines.push(`${sign}₹${entry.amountInr} · ${entry.reference} (${entry.note})`);
    }
  }
  return lines.join('\n');
}

function normalizeButtonCommand(rawText: string): string {
  const t = rawText.trim().toLowerCase();
  if (t.includes('claim task')) return '/claim';
  if (t === '⏱ status' || t === 'status') return '/status';
  if (t === '👤 profile' || t === 'profile') return '/profile';
  if (t === '💰 wallet' || t === 'wallet') return '/wallet';
  if (t === '🌐 language' || t === 'language') return '/lang';
  if (t === '❓ help' || t === 'help') return '/help';
  return rawText.trim();
}

async function handleCallbackQuery(
  query: Record<string, unknown>,
  ctx: TelegramUpdateContext,
): Promise<void> {
  const queryId = typeof query.id === 'string' ? query.id : '';
  const data = typeof query.data === 'string' ? query.data.trim() : '';
  const from = (query.from || {}) as Record<string, unknown>;
  const message = (query.message || {}) as Record<string, unknown>;
  const chat = (message.chat || {}) as Record<string, unknown>;

  const fromId = from.id;
  const chatId = chat.id;
  const messageId = typeof message.message_id === 'number' ? message.message_id : undefined;

  if (
    fromId === undefined ||
    chatId === undefined ||
    !/^\d+$/.test(String(fromId)) ||
    !/^-?\d+$/.test(String(chatId))
  ) {
    await answerCallbackQuery(queryId);
    return;
  }

  const displayName = [from.first_name, from.last_name].filter((v) => typeof v === 'string').join(' ').trim();
  const user = getOrCreateBotUser(String(fromId), String(chatId), displayName || undefined);

  if (data === 'task:refresh') {
    const active = getActiveClaim(user.userId);
    if (!active) {
      await answerCallbackQuery(queryId, user.lang === 'hi' ? 'Koi active task nahi hai.' : 'No active task.');
      if (messageId) {
        await editChatMessage(
          chatId as number,
          messageId,
          user.lang === 'hi'
            ? '⏱ Koi active task nahi hai (ya timer expire ho gaya). Naya task lene ke liye Claim Task dabao.'
            : '⏱ No active task (or timer expired). Tap Claim Task to get a new task.',
        );
      }
      return;
    }
    const card = buildClaimCard(active, user.lang, true);
    await answerCallbackQuery(
      queryId,
      `Timer: ${formatRemaining(active.expiresAt - Date.now())}`,
    );
    if (messageId) {
      await editChatMessage(chatId as number, messageId, card.text, card.buttons);
    }
    return;
  }

  if (data === 'task:verify_hint') {
    const active = getActiveClaim(user.userId);
    if (!active) {
      await answerCallbackQuery(queryId, user.lang === 'hi' ? 'Pehle Claim Task dabao.' : 'Claim a task first.');
      return;
    }
    await answerCallbackQuery(
      queryId,
      user.lang === 'hi'
        ? `6-digit code ${active.otpPreview} seedha message mein bhejo.`
        : `Reply with the 6-digit code ${active.otpPreview}.`,
    );
    return;
  }

  if (data === 'task:cancel') {
    const ok = cancelActiveClaim(user.userId);
    await answerCallbackQuery(
      queryId,
      ok
        ? user.lang === 'hi'
          ? 'Task cancel ho gaya.'
          : 'Task cancelled.'
        : user.lang === 'hi'
          ? 'Koi active task nahi tha.'
          : 'No active task found.',
    );
    if (messageId) {
      await editChatMessage(
        chatId as number,
        messageId,
        user.lang === 'hi'
          ? 'Task cancel kar diya gaya. Naya task lene ke liye Claim Task dabao.'
          : 'Task cancelled. Tap Claim Task whenever you are ready for another task.',
      );
    }
    return;
  }

  if (data.startsWith('review:approve:') || data.startsWith('review:reject:')) {
    if (!isAuthorizedTelegramAdmin(String(fromId), String(chatId))) {
      await answerCallbackQuery(queryId, 'Admin group access required.');
      return;
    }
    const parts = data.split(':');
    const decision = parts[1] === 'approve' ? 'approved' : 'rejected';
    const subId = parts[2] || '';
    const outcome = reviewSubmission(subId, decision);
    if (!outcome.ok || !outcome.submission) {
      await answerCallbackQuery(queryId, outcome.error || 'Could not update submission.');
      return;
    }
    const sub = outcome.submission;
    await answerCallbackQuery(queryId, `${sub.id} ${decision}`);
    if (messageId) {
      await editChatMessage(
        chatId as number,
        messageId,
        `${decision === 'approved' ? '✅ APPROVED' : '❌ REJECTED'} — ${sub.id}\nTask: ${sub.taskId} (${sub.taskTitle})\nMember: ${sub.userName}\nReward: ₹${sub.rewardInr}`,
      );
    }
    await sendChatMessage(
      sub.chatId,
      decision === 'approved'
        ? `🎉 Approved! ${sub.id} (${sub.taskTitle})\n+₹${sub.rewardInr} aapke wallet mein credit ho gaye hain. Check /wallet`
        : `❌ Rejected: ${sub.id} (${sub.taskTitle}). Naya task lene ke liye Claim Task dabao.`,
    );
    return;
  }

  await answerCallbackQuery(queryId);
}

async function handleVerifySubmission(user: BotUserProfile, code: string): Promise<void> {
  const result = submitOtpVerification(user, code);
  if (!result.ok) {
    if (result.status === 'no_active') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? 'Abhi koi active task nahi hai. Pehle "Claim Task" dabao.'
          : 'You do not have an active task. Tap "Claim Task" first.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else if (result.status === 'expired') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? '⏰ Timer expire ho gaya tha. Naya task lene ke liye "Claim Task" dabao.'
          : '⏰ That task expired. Tap "Claim Task" to retry.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else if (result.status === 'too_many_attempts') {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? 'Bahut zyada galat attempts. Task cancel kar diya gaya — "Claim Task" se naya task lo.'
          : 'Too many invalid attempts. Task cancelled — tap "Claim Task" for a new task.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    } else {
      await sendChatMessage(
        user.chatId,
        user.lang === 'hi'
          ? `Galat code. Attempts bache: ${result.attemptsLeft ?? 0}. Sahi 6-digit sandbox code bhejo.`
          : `Invalid code. Attempts left: ${result.attemptsLeft ?? 0}. Enter the 6-digit sandbox code.`,
      );
    }
    return;
  }

  const sub = result.submission!;
  await sendChatMessage(
    user.chatId,
    user.lang === 'hi'
      ? [
          '✅ Task Submit Ho Gaya!',
          `Submission: ${sub.id}`,
          `Task: ${sub.taskId} — ${sub.taskTitle}`,
          `Status: Pending Review (Admin approval ke baad ₹${sub.rewardInr} wallet mein credit honge)`,
          '',
          'Status dekhne ke liye "Status" ya /status dabao.',
        ].join('\n')
      : [
          '✅ Task Submitted!',
          `Submission: ${sub.id}`,
          `Task: ${sub.taskId} — ${sub.taskTitle}`,
          `Status: Pending Review (₹${sub.rewardInr} will be credited upon approval)`,
          '',
          'Tap "Status" or send /status to track review.',
        ].join('\n'),
    { replyKeyboard: getMenuKeyboard(user.lang) },
  );

  // Notify configured private admin backup group with inline Approve / Reject buttons
  await sendGroupMessage(
    [
      '📥 New Task Submission',
      `Submission: ${sub.id}`,
      `Task: ${sub.taskId} — ${sub.taskTitle}`,
      `Member: ${sub.userName} (ID: ${sub.userId})`,
      `Reward: ₹${sub.rewardInr}`,
    ].join('\n'),
    {
      inlineKeyboard: [
        [
          { text: `✅ Approve ₹${sub.rewardInr}`, callback_data: `review:approve:${sub.id}` },
          { text: '❌ Reject', callback_data: `review:reject:${sub.id}` },
        ],
      ],
    },
  );
}

export async function handleTelegramWebhookUpdate(
  body: Record<string, unknown>,
  ctx: TelegramUpdateContext,
): Promise<void> {
  if (body.callback_query && typeof body.callback_query === 'object') {
    await handleCallbackQuery(body.callback_query as Record<string, unknown>, ctx);
    return;
  }

  const message = body.message as Record<string, unknown> | undefined;
  const rawText = typeof message?.text === 'string' ? message.text.trim() : '';
  const from = (message?.from || {}) as Record<string, unknown>;
  const chat = (message?.chat || {}) as Record<string, unknown>;

  const fromId = from.id;
  const chatId = chat.id;
  const chatType = typeof chat.type === 'string' ? chat.type : '';

  if (
    !rawText ||
    fromId === undefined ||
    chatId === undefined ||
    !/^-?\d+$/.test(String(chatId)) ||
    !/^\d+$/.test(String(fromId))
  ) {
    return;
  }

  const displayName = [from.first_name, from.last_name].filter((v) => typeof v === 'string').join(' ').trim();
  const user = getOrCreateBotUser(String(fromId), String(chatId), displayName || undefined);
  const normalized = normalizeButtonCommand(rawText);

  // Allow replying directly with the 6-digit sandbox code when a task is active
  if (!normalized.startsWith('/') && /^\d{6}$/.test(normalized.replace(/\s+/g, ''))) {
    if (getActiveClaim(user.userId)) {
      await handleVerifySubmission(user, normalized);
      return;
    }
  }

  if (!normalized.startsWith('/')) {
    if (chatType === 'private') {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? 'Neeche menu buttons use karo ya /help bhejo.'
          : 'Use the menu buttons below or send /help.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
    }
    return;
  }

  const firstSpace = normalized.indexOf(' ');
  const cmdPart = firstSpace === -1 ? normalized : normalized.slice(0, firstSpace);
  const args = firstSpace === -1 ? '' : normalized.slice(firstSpace + 1).trim();
  const cmd = cmdPart.split('@')[0].toLowerCase();
  const isAdminInGroup = isAuthorizedTelegramAdmin(String(fromId), String(chatId));

  if (cmd === '/start' || cmd === '/help') {
    if (isAdminInGroup) {
      await sendGroupMessage(
        [
          'TaskDesk Admin Group Commands:',
          '/stats — Live bot queue & latest backup counts',
          '/tasks — List active bot tasks',
          '/pending — List submissions waiting for review',
          '/addtask Title | Instructions | 5 — Add a new task directly',
          '/approve SUB-1001 — Approve submission & credit wallet',
          '/reject SUB-1001 — Reject submission',
          '/backup — Backup guide',
          '/restore — Recovery guide',
          '/admins — Server admin email count',
        ].join('\n'),
      );
      return;
    }

    const stats = getBotStats();
    const welcome =
      user.lang === 'hi'
        ? [
            `Namaste ${user.displayName}! TaskDesk Bot mein swagat hai.`,
            `Ab sab kuch seedha yahin Telegram bot mein chalega — koi website link nahi kholna padega.`,
            '',
            `Open tasks: ${stats.openTasks} · Reward: ₹5 per approved task`,
            '',
            'Commands:',
            '/task — Naya task assign karo',
            '/verify <code> — Active task ka sandbox code submit karo',
            '/status — Live timer aur submission status',
            '/wallet — Balance, ledger & /upi /withdraw',
            '/profile — Member ID & stats',
            '/lang — English ↔ Hinglish',
            '',
            'Note: Kabhi real password, Gmail ya personal OTP share mat karo.',
          ].join('\n')
        : [
            `Welcome ${user.displayName} to TaskDesk Bot!`,
            'Claim and complete internal micro-tasks right here inside Telegram — no external website required.',
            '',
            `Open tasks: ${stats.openTasks} · Reward: ₹5 per approved task`,
            '',
            'Commands:',
            '/task — Assign the next available task',
            '/verify <code> — Submit the 6-digit sandbox code',
            '/status — Live timer & submission status',
            '/wallet — Balance, ledger, /upi & /withdraw',
            '/profile — Member ID & stats',
            '/lang — Switch English ↔ Hinglish',
            '',
            'Note: Never share real passwords, emails, or personal OTPs.',
          ].join('\n');

    await sendChatMessage(chatId as number, welcome, {
      replyKeyboard: getMenuKeyboard(user.lang),
    });
    return;
  }

  if (cmd === '/task' || cmd === '/claim') {
    const result = claimNextTask(user);
    if (!result.ok) {
      await sendChatMessage(chatId as number, result.error, {
        replyKeyboard: getMenuKeyboard(user.lang),
      });
      return;
    }
    const card = buildClaimCard(result.claim, user.lang, result.alreadyActive);
    await sendChatMessage(chatId as number, card.text, {
      inlineKeyboard: card.buttons,
    });
    return;
  }

  if (cmd === '/verify') {
    if (!args) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? 'Usage: /verify 123456 (apne active task ka 6-digit code bhejo).'
          : 'Usage: /verify 123456 (send the 6-digit code from your active task).',
      );
      return;
    }
    await handleVerifySubmission(user, args);
    return;
  }

  if (cmd === '/status') {
    const active = getActiveClaim(user.userId);
    if (active) {
      const card = buildClaimCard(active, user.lang, true);
      await sendChatMessage(chatId as number, card.text, {
        inlineKeyboard: card.buttons,
      });
      return;
    }
    const last = getLatestUserSubmission(user.userId);
    if (!last) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? 'Abhi koi active ya past task nahi hai. Start karne ke liye "Claim Task" dabao.'
          : 'No active or past tasks yet. Tap "Claim Task" to get started.',
        { replyKeyboard: getMenuKeyboard(user.lang) },
      );
      return;
    }
    await sendChatMessage(
      chatId as number,
      user.lang === 'hi'
        ? `Last Submission: ${last.id}\nTask: ${last.taskId} — ${last.taskTitle}\nStatus: ${last.status}\nReward: ₹${last.rewardInr}\n\nNaya task lene ke liye "Claim Task" dabao.`
        : `Last Submission: ${last.id}\nTask: ${last.taskId} — ${last.taskTitle}\nStatus: ${last.status}\nReward: ₹${last.rewardInr}\n\nTap "Claim Task" for a new task.`,
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
    return;
  }

  if (cmd === '/wallet') {
    await sendChatMessage(chatId as number, buildWalletText(user), {
      replyKeyboard: getMenuKeyboard(user.lang),
    });
    return;
  }

  if (cmd === '/upi') {
    if (!args) {
      await sendChatMessage(
        chatId as number,
        user.lang === 'hi'
          ? `Saved UPI: ${user.upiId || 'Not set'}\nSave karne ke liye: /upi yourname@okaxis`
          : `Saved UPI: ${user.upiId || 'Not set'}\nTo save: /upi yourname@okaxis`,
      );
      return;
    }
    const res = setUserUpi(user, args);
    await sendChatMessage(
      chatId as number,
      res.ok
        ? user.lang === 'hi'
          ? `✅ UPI ID save ho gayi: ${user.upiId}\nAb /withdraw 10 se payout request bhej sakte ho.`
          : `✅ UPI ID saved: ${user.upiId}\nYou can now request payouts with /withdraw 10.`
        : res.error || 'Invalid UPI ID.',
    );
    return;
  }

  if (cmd === '/withdraw') {
    const amount = Number(args);
    const res = requestWithdrawal(user, amount);
    if (!res.ok || !res.withdrawal) {
      await sendChatMessage(chatId as number, res.error || 'Could not create withdrawal.');
      return;
    }
    const wd = res.withdrawal;
    await sendChatMessage(
      chatId as number,
      user.lang === 'hi'
        ? `✅ Withdrawal Request Received!\nRef: ${wd.id}\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}\nStatus: Manual Payout Pending`
        : `✅ Withdrawal Request Received!\nRef: ${wd.id}\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}\nStatus: Manual Payout Pending`,
    );
    await sendGroupMessage(
      `💸 New Manual UPI Payout Request\nRef: ${wd.id}\nMember: ${wd.userName} (${wd.userId})\nAmount: ₹${wd.amountInr}\nUPI: ${wd.upiId}`,
    );
    return;
  }

  if (cmd === '/profile') {
    const w = getUserWalletSummary(user.userId);
    await sendChatMessage(
      chatId as number,
      [
        `👤 ${user.displayName}`,
        `Telegram ID: ${user.userId}`,
        `Language: ${user.lang === 'hi' ? 'Hinglish' : 'English'}`,
        `UPI ID: ${user.upiId || 'Not set'}`,
        `Approved Tasks: ${w.approvedCount}`,
        `Pending Review: ${w.pendingCount}`,
        `Approved Balance: ₹${w.approvedBalance}`,
      ].join('\n'),
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
    return;
  }

  if (cmd === '/lang') {
    const next = toggleUserLang(user.userId);
    await sendChatMessage(
      chatId as number,
      next === 'hi'
        ? '🌐 Language Hinglish set ho gayi.'
        : '🌐 Language switched to English.',
      { replyKeyboard: getMenuKeyboard(next) },
    );
    return;
  }

  // --- Admin-only commands inside TELEGRAM_BACKUP_GROUP_ID ---
  const adminCommands = new Set([
    '/stats',
    '/tasks',
    '/pending',
    '/addtask',
    '/approve',
    '/reject',
    '/backup',
    '/restore',
    '/admins',
  ]);

  if (adminCommands.has(cmd)) {
    if (!isAdminInGroup) {
      if (chatType === 'private') {
        await sendChatMessage(
          chatId as number,
          'This admin command only works inside the authorized private backup group.',
        );
      }
      return;
    }

    if (cmd === '/stats') {
      const s = getBotStats();
      const latest = ctx.getLatestBackup();
      const lines = [
        '📊 TaskDesk Bot Live Stats:',
        `Members: ${s.users}`,
        `Open Tasks: ${s.openTasks}/${s.totalTasks}`,
        `Active Claims: ${s.activeClaims}`,
        `Pending Reviews: ${s.pendingReviews}`,
        `Approved Submissions: ${s.approvedSubmissions}`,
        `Withdrawal Requests: ${s.withdrawals}`,
      ];
      if (latest) {
        const c = latest.counts;
        lines.push(
          '',
          `Latest Web Backup (${latest.exportedAt}):`,
          `Tasks: ${c.tasks ?? 0} | Subs: ${c.submissions ?? 0} | Ledger: ${c.ledger ?? 0} | Payouts: ${c.withdrawals ?? 0}`,
        );
      }
      await sendGroupMessage(lines.join('\n'));
      return;
    }

    if (cmd === '/tasks') {
      const list = listAllTasks();
      const lines = list.map((t) => `${t.id} [₹${t.rewardInr}] (${t.status}) — ${t.title}`);
      await sendGroupMessage(lines.length > 0 ? lines.join('\n') : 'No tasks in queue.');
      return;
    }

    if (cmd === '/pending') {
      const pending = getPendingSubmissions();
      if (pending.length === 0) {
        await sendGroupMessage('No submissions waiting for review.');
        return;
      }
      for (const sub of pending.slice(0, 5)) {
        await sendGroupMessage(
          `⏳ ${sub.id} — ${sub.taskId} (${sub.taskTitle})\nMember: ${sub.userName} · ₹${sub.rewardInr}`,
          {
            inlineKeyboard: [
              [
                { text: `✅ Approve ₹${sub.rewardInr}`, callback_data: `review:approve:${sub.id}` },
                { text: '❌ Reject', callback_data: `review:reject:${sub.id}` },
              ],
            ],
          },
        );
      }
      return;
    }

    if (cmd === '/addtask') {
      const parts = args.split('|').map((s) => s.trim());
      const title = parts[0] || '';
      const instructions = parts[1] || '';
      const reward = parts[2] ? Number(parts[2]) : 5;
      const res = addAdminTask(title, instructions, reward);
      await sendGroupMessage(
        res.ok && res.task
          ? `✅ Added ${res.task.id}: ${res.task.title} (₹${res.task.rewardInr})`
          : `Usage: /addtask Title | Instructions | 5\nError: ${res.error}`,
      );
      return;
    }

    if (cmd === '/approve' || cmd === '/reject') {
      const decision = cmd === '/approve' ? 'approved' : 'rejected';
      const outcome = reviewSubmission(args, decision);
      if (!outcome.ok || !outcome.submission) {
        await sendGroupMessage(`Usage: ${cmd} SUB-1001\nError: ${outcome.error}`);
        return;
      }
      const sub = outcome.submission;
      await sendGroupMessage(
        `${decision === 'approved' ? '✅ Approved' : '❌ Rejected'} ${sub.id} (${sub.taskTitle}) — ₹${sub.rewardInr}`,
      );
      await sendChatMessage(
        sub.chatId,
        decision === 'approved'
          ? `🎉 Approved! ${sub.id} (${sub.taskTitle})\n+₹${sub.rewardInr} aapke wallet mein credit ho gaye hain. Check /wallet`
          : `❌ Rejected: ${sub.id} (${sub.taskTitle}). Naya task lene ke liye Claim Task dabao.`,
      );
      return;
    }

    if (cmd === '/backup') {
      await sendGroupMessage(
        'To save a full web snapshot to this group, open Admin Panel -> Backup & Recovery -> Send Backup to Group (or Download JSON).',
      );
      return;
    }

    if (cmd === '/restore') {
      await sendGroupMessage(
        'Crash Recovery: Download the latest taskdesk-backup-*.json file from this group, open Admin Panel -> Backup & Recovery -> Restore from JSON, preview counts, and click Confirm Restore.',
      );
      return;
    }

    if (cmd === '/admins') {
      await sendGroupMessage(
        `Configured server admin emails: ${ctx.adminEmailCount}. Manage multiple Firestore admins inside Admin Panel -> Admins.`,
      );
      return;
    }
  }

  if (chatType === 'private') {
    await sendChatMessage(
      chatId as number,
      user.lang === 'hi'
        ? 'Command samajh nahi aaya. /help bhejo ya neeche buttons dabao.'
        : 'Unknown command. Send /help or use the buttons below.',
      { replyKeyboard: getMenuKeyboard(user.lang) },
    );
  }
}
