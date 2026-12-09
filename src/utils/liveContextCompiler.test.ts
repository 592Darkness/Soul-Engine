import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SOUL_PERMISSIONS, type PersonalContextHubState } from '../types/soul.ts';
import {
  encodeRfc2822Message,
  isValidEmailAddress,
  sanitizeEmailRecipient,
  sendGmailMessage,
  type WorkspaceContextSnapshot,
} from '../services/workspaceContextService.ts';
import { compileLiveSoulContext, parseActionProposalsFromReply } from './liveContextCompiler.ts';

const MOCK_WORKSPACE: WorkspaceContextSnapshot = {
  gmail: {
    lastSynced: 1700000000000,
    items: [
      {
        id: 'm1',
        threadId: 't1',
        from: 'Alex <alex@example.com>',
        subject: 'Launch Checklist',
        date: 'Mon',
        snippet: 'Can we ship by Friday?',
      },
    ],
  },
  calendar: {
    lastSynced: 1700000000000,
    items: [
      {
        id: 'c1',
        summary: 'Product Sync',
        start: '2099-12-08T16:00:00.000Z',
        end: '2099-12-08T17:00:00.000Z',
        location: 'Room 12',
      },
    ],
  },
  tasks: {
    lastSynced: 1700000000000,
    items: [
      {
        id: 'task-42',
        title: 'Finalize onboarding deck',
        status: 'needsAction',
        updated: '2099-12-07T00:00:00Z',
      },
    ],
  },
  drive: {
    lastSynced: 1700000000000,
    items: [
      {
        id: 'd1',
        name: 'Q4 Spec',
        mimeType: 'application/vnd.google-apps.document',
        modifiedTime: '2099-12-07T00:00:00Z',
        extractedText: 'Core release goals for Q4.',
      },
    ],
  },
  contacts: {
    lastSynced: 1700000000000,
    items: [{ resourceName: 'people/1', displayName: 'Jordan Lee', email: 'jordan@example.com' }],
  },
};

const PERSONAL_HUB: PersonalContextHubState = {
  icsCalendar: {
    url: 'https://example.com/cal.ics',
    label: 'School Feed',
    lastSynced: 1700000000000,
    cachedEvents: [
      { uid: 'i1', summary: 'Algorithms Lecture', start: '2099-12-09T14:00:00.000Z', end: '2099-12-09T15:00:00.000Z' },
    ],
  },
  github: {
    username: 'octocat',
    lastSynced: 1700000000000,
    cachedData: {
      repos: [{ name: 'soul-engine', language: 'TypeScript', pushed_at: '2099-12-07T00:00:00Z', html_url: 'https://github.com/octocat/soul-engine' }],
      recentEvents: [{ type: 'PushEvent', repo: 'octocat/soul-engine', created_at: '2099-12-07T00:00:00Z' }],
    },
  },
  localNotes: [
    { id: 'n1', name: 'ideas.md', content: 'Remember to water plants.', sizeBytes: 25, lastModified: 1700000000000 },
  ],
  customWebhook: {
    url: 'https://api.example.com/status',
    lastSynced: 1700000000000,
    cachedData: '{"focus":"deep work"}',
  },
};

test('compileLiveSoulContext strictly respects per-Soul permissions', () => {
  const result = compileLiveSoulContext({
    soul: {
      id: 's1',
      name: 'Aria',
      permissions: {
        ...DEFAULT_SOUL_PERMISSIONS,
        gmail: 'off',
        calendar: 'read',
        tasks: 'propose_actions',
        drive: 'read',
        contacts: 'off',
        icsCalendar: 'read',
        github: 'read',
        localNotes: 'read',
        customWebhook: 'off',
      },
    },
    workspace: MOCK_WORKSPACE,
    personalContext: PERSONAL_HUB,
    selectedDriveIds: ['d1'],
  });

  assert.match(result.promptBlock, /\[LIVE_USER_CONTEXT\]/);
  assert.ok(!result.promptBlock.includes('Launch Checklist'), 'Gmail must not be leaked when off');
  assert.ok(!result.promptBlock.includes('Jordan Lee'), 'Contacts must not be leaked when off');
  assert.ok(!result.promptBlock.includes('deep work'), 'Webhook must not be leaked when off');
  assert.ok(result.promptBlock.includes('Product Sync'));
  assert.ok(result.promptBlock.includes('Finalize onboarding deck'));
  assert.ok(result.promptBlock.includes('Core release goals for Q4.'));
  assert.ok(result.promptBlock.includes('Algorithms Lecture'));
  assert.ok(result.promptBlock.includes('soul-engine'));
  assert.ok(result.promptBlock.includes('Remember to water plants.'));
  assert.ok(result.promptBlock.includes('create_task'));
  assert.ok(!result.promptBlock.includes('create_email_draft'));
});

test('parseActionProposalsFromReply extracts valid permitted actions and strips raw tags', () => {
  const raw = [
    'got it! adding that task for you right now',
    '[[PROPOSED_ACTION {"actionId":"a1","type":"create_task","title":"Submit tax form","due":"2099-12-10T17:00:00Z"}]]',
    '[[PROPOSED_ACTION {"actionId":"a2","type":"send_email","to":"x@example.com","subject":"Hi","body":"Test"}]]',
  ].join('\n');

  const { cleanText, proposals } = parseActionProposalsFromReply(raw, {
    ...DEFAULT_SOUL_PERMISSIONS,
    tasks: 'propose_actions',
    gmail: 'read', // read only -> send_email must be rejected!
  });

  assert.equal(cleanText, 'got it! adding that task for you right now');
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].payload.type, 'create_task');
  assert.equal(proposals[0].payload.title, 'Submit tax form');
  assert.equal(proposals[0].status, 'pending');
});

test('sanitizeEmailRecipient strips placeholder strings and bracketed text while keeping valid addresses', () => {
  assert.equal(sanitizeEmailRecipient('[Recipient needed]'), '');
  assert.equal(sanitizeEmailRecipient('[Insert email]'), '');
  assert.equal(sanitizeEmailRecipient('[TBD]'), '');
  assert.equal(sanitizeEmailRecipient('[any custom placeholder]'), '');
  assert.equal(sanitizeEmailRecipient('none'), '');
  assert.equal(sanitizeEmailRecipient('N/A'), '');
  assert.equal(sanitizeEmailRecipient('n/a'), '');
  assert.equal(sanitizeEmailRecipient('TBD'), '');
  assert.equal(sanitizeEmailRecipient('Alex <[Recipient needed]>'), '');
  assert.equal(sanitizeEmailRecipient('alex@example.com'), 'alex@example.com');
  assert.equal(
    sanitizeEmailRecipient('Alex Rivera <alex@example.com>'),
    'Alex Rivera <alex@example.com>'
  );
  assert.equal(isValidEmailAddress('alex@example.com'), true);
  assert.equal(isValidEmailAddress('Alex Rivera <alex@example.com>'), true);
  assert.equal(isValidEmailAddress('[Recipient needed]'), false);
  assert.equal(isValidEmailAddress('not-an-email'), false);
});

test('parseActionProposalsFromReply accepts recipient-less gmail drafts and strips placeholder recipients', () => {
  const raw = [
    'here are two email drafts ready for you',
    '[[PROPOSED_ACTION {"actionId":"d1","type":"create_email_draft","to":"[Recipient needed]","subject":"Checking in","body":"Hey there"}]]',
    '[[PROPOSED_ACTION {"actionId":"d2","type":"gmail_draft","to":"N/A","subject":"Follow up","body":"Let me know"}]]',
    '[[PROPOSED_ACTION {"actionId":"d3","type":"create_email_draft","subject":"No To Field","body":"Draft body"}]]',
  ].join('\n');

  const { cleanText, proposals } = parseActionProposalsFromReply(raw, {
    ...DEFAULT_SOUL_PERMISSIONS,
    gmail: 'propose_actions',
  });

  assert.equal(cleanText, 'here are two email drafts ready for you');
  assert.equal(proposals.length, 3);
  assert.equal(proposals[0].payload.type, 'create_email_draft');
  assert.equal(proposals[0].payload.to, '');
  assert.equal(proposals[1].payload.type, 'create_email_draft');
  assert.equal(proposals[1].payload.to, '');
  assert.equal(proposals[2].payload.type, 'create_email_draft');
  assert.equal(proposals[2].payload.to, '');
});

test('encodeRfc2822Message omits To header when blank or invalid and includes it for valid recipients', () => {
  const decodeRaw = (b64url: string) => {
    const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(padded, 'base64').toString('utf-8');
  };

  const blankDraftRaw = decodeRaw(
    encodeRfc2822Message({ to: '', subject: 'Weekly Notes', body: 'Hello world' })
  );
  assert.ok(!/^To:/m.test(blankDraftRaw), 'Blank draft must omit To header');
  assert.match(blankDraftRaw, /^Subject: Weekly Notes/m);

  const placeholderDraftRaw = decodeRaw(
    encodeRfc2822Message({ to: '[Recipient needed]', subject: 'Draft', body: 'Body' })
  );
  assert.ok(!/^To:/m.test(placeholderDraftRaw), 'Placeholder To must be omitted');

  const invalidDraftRaw = decodeRaw(
    encodeRfc2822Message({ to: 'just-a-name', subject: 'Draft', body: 'Body' })
  );
  assert.ok(!/^To:/m.test(invalidDraftRaw), 'Invalid To must be omitted');

  const validDraftRaw = decodeRaw(
    encodeRfc2822Message({
      to: 'Alice Smith <alice@example.com>',
      subject: 'Hello',
      body: 'Body text',
    })
  );
  assert.match(validDraftRaw, /^To: Alice Smith <alice@example\.com>/m);
});

test('sendGmailMessage rejects blank or placeholder recipients strictly', async () => {
  await assert.rejects(
    () =>
      sendGmailMessage({
        to: '[Recipient needed]',
        subject: 'Test',
        body: 'Body',
      }),
    /valid recipient email address/i
  );
  await assert.rejects(
    () =>
      sendGmailMessage({
        to: '',
        subject: 'Test',
        body: 'Body',
      }),
    /valid recipient email address/i
  );
});
