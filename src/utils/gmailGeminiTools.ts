import { Type, type FunctionDeclaration } from '@google/genai';
import type { WorkspaceServerDeps } from './googleWorkspaceServer.ts';
import {
  GMAIL_MODIFY_SCOPE,
  GmailInsufficientScopeError,
  gmailBatchGetMessages,
  gmailBatchModifyThreads,
  gmailComposeEmail,
  gmailCreateDraft,
  gmailCreateLabel,
  gmailDeleteDraft,
  gmailForwardEmail,
  gmailGetThread,
  gmailListDrafts,
  gmailListLabels,
  gmailListSubscriptions,
  gmailMarkSpam,
  gmailModifyThreadLabels,
  gmailReadAttachment,
  gmailReplyEmail,
  gmailSearchThreads,
  gmailSnoozeThreads,
  gmailTrashThreads,
  gmailUnsubscribe,
  gmailUpdateDraft,
  type GmailAttachmentInput,
  type GmailUiAction,
} from './gmailWorkspaceTools.ts';
import type { ServicePermissionLevel } from '../types/soul.ts';

const READ_GMAIL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'gmail_search_threads',
    description:
      'Search Gmail threads using standard Gmail query operators (from:, to:, subject:, is:unread, in:inbox, category:, after:YYYY/MM/DD, before:YYYY/MM/DD, has:attachment, etc.). Returns thread metadata including id, messageCount, subject, sender, recipients, date, labelIds, and snippet.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Gmail search query string (e.g. "in:inbox is:unread", "from:billing@stripe.com has:attachment").',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Maximum number of threads to return (1-25, default 10).',
        },
        pageToken: {
          type: Type.STRING,
          description: 'Optional pagination token from a previous search result.',
        },
      },
    },
  },
  {
    name: 'gmail_get_thread',
    description:
      'Fetch all messages in a Gmail thread with full decoded text/plain bodies (falling back to stripped HTML-to-plain-text), full headers (From, To, Cc, Bcc, Subject, Date, Message-ID, References), and attachment metadata.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadId: {
          type: Type.STRING,
          description: 'The Gmail thread ID to hydrate.',
        },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'gmail_batch_get_messages',
    description:
      'Fetch multiple Gmail messages by ID with full decoded text/plain bodies (or stripped HTML fallback), headers, and attachment metadata.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Array of Gmail message IDs to fetch (max 15).',
        },
      },
      required: ['messageIds'],
    },
  },
  {
    name: 'gmail_read_attachment',
    description:
      'Fetch and decode text-based attachment content (.txt, .csv, .json, .md, .html, .ics) from a Gmail message so invoices, logs, calendar invites, or exported files can be inspected.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: {
          type: Type.STRING,
          description: 'Gmail message ID containing the attachment.',
        },
        attachmentId: {
          type: Type.STRING,
          description: 'Attachment ID from the message attachment metadata.',
        },
      },
      required: ['messageId', 'attachmentId'],
    },
  },
  {
    name: 'gmail_list_drafts',
    description: 'List existing Gmail drafts matching an optional search query.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Optional Gmail search query to filter drafts.',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Maximum drafts to return (1-25, default 10).',
        },
      },
    },
  },
  {
    name: 'gmail_list_labels',
    description: 'List all Gmail system and user labels with their IDs and names.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'gmail_list_subscriptions',
    description:
      'Scan recent mailbox messages for List-Unsubscribe and List-Unsubscribe-Post headers to identify recurring newsletters/subscriptions and whether one-click unsubscribe is supported.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

const ATTACHMENT_INPUT_SCHEMA = {
  type: Type.ARRAY,
  description: 'Optional list of attachment references or inline text attachments.',
  items: {
    type: Type.OBJECT,
    properties: {
      filename: { type: Type.STRING },
      mimeType: { type: Type.STRING },
      contentText: { type: Type.STRING },
      attachmentId: { type: Type.STRING },
      sourceMessageId: { type: Type.STRING },
    },
    required: ['filename'],
  },
};

const PROPOSE_GMAIL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'gmail_compose_email',
    description:
      'Prepare a new outbound email and render an interactive editable confirmation card in chat. Never sends automatically; the user must click Send.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING, description: 'Recipient email address(es), comma-separated.' },
        cc: { type: Type.STRING, description: 'Optional Cc recipient(s).' },
        bcc: { type: Type.STRING, description: 'Optional Bcc recipient(s).' },
        subject: { type: Type.STRING, description: 'Email subject line.' },
        body: { type: Type.STRING, description: 'Clean plain-text email body.' },
        attachments: ATTACHMENT_INPUT_SCHEMA,
      },
      required: ['subject', 'body'],
    },
  },
  {
    name: 'gmail_reply_email',
    description:
      'Prepare a threaded reply (or reply-all) to an existing message/thread. Automatically resolves In-Reply-To, References, recipients, and Re: subject from the target message, and renders an editable confirmation card in chat.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: { type: Type.STRING, description: 'Target Gmail message ID to reply to.' },
        threadId: { type: Type.STRING, description: 'Target Gmail thread ID (optional if messageId is provided).' },
        body: { type: Type.STRING, description: 'Clean plain-text reply body.' },
        replyAll: { type: Type.BOOLEAN, description: 'True to reply to all To/Cc recipients; false to reply only to sender.' },
        attachments: ATTACHMENT_INPUT_SCHEMA,
      },
      required: ['body'],
    },
  },
  {
    name: 'gmail_forward_email',
    description:
      'Prepare to forward an existing email message with an optional note and original attachments, rendering an editable confirmation card in chat.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: { type: Type.STRING, description: 'Gmail message ID to forward.' },
        to: { type: Type.STRING, description: 'Recipient email address(es).' },
        cc: { type: Type.STRING, description: 'Optional Cc recipient(s).' },
        bcc: { type: Type.STRING, description: 'Optional Bcc recipient(s).' },
        forwardNote: { type: Type.STRING, description: 'Optional intro note placed above the forwarded message.' },
        attachments: ATTACHMENT_INPUT_SCHEMA,
      },
      required: ['messageId'],
    },
  },
  {
    name: 'gmail_create_draft',
    description: 'Create a Gmail draft directly in the user mailbox.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING },
        cc: { type: Type.STRING },
        bcc: { type: Type.STRING },
        subject: { type: Type.STRING },
        body: { type: Type.STRING },
        replyToMessageId: {
          type: Type.STRING,
          description: 'Optional message ID to link this draft as a threaded reply.',
        },
      },
      required: ['subject', 'body'],
    },
  },
  {
    name: 'gmail_update_draft',
    description:
      'Update an existing Gmail draft using merge semantics: omitted fields preserve their existing draft values.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        draftId: { type: Type.STRING, description: 'Draft ID to update.' },
        to: { type: Type.STRING },
        cc: { type: Type.STRING },
        bcc: { type: Type.STRING },
        subject: { type: Type.STRING },
        body: { type: Type.STRING },
      },
      required: ['draftId'],
    },
  },
  {
    name: 'gmail_delete_draft',
    description:
      'Request user confirmation in chat to permanently delete a Gmail draft.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        draftId: { type: Type.STRING, description: 'Draft ID to delete.' },
      },
      required: ['draftId'],
    },
  },
  {
    name: 'gmail_create_label',
    description: 'Create a new Gmail label (or return the existing label if it already exists).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Label name to create.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'gmail_modify_thread_labels',
    description:
      'Add or remove labels on a Gmail thread (supports archiving by removing INBOX, marking read/unread via UNREAD, starring via STARRED, moving categories via CATEGORY_PERSONAL/CATEGORY_UPDATES/CATEGORY_PROMOTIONS, or custom labels).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadId: { type: Type.STRING },
        addLabelIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        removeLabelIds: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'gmail_batch_modify_threads',
    description:
      'Batch add or remove labels across multiple Gmail threads at once (archive, mark read/unread, star, categorize, or apply custom labels).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        addLabelIds: { type: Type.ARRAY, items: { type: Type.STRING } },
        removeLabelIds: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_snooze_threads',
    description:
      'Snooze one or more Gmail threads by ensuring a "Snoozed" label exists, applying it, and archiving the threads out of INBOX.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadIds: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_trash_threads',
    description:
      'Request user confirmation in chat to move one or more Gmail threads to Trash.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadIds: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_mark_spam',
    description:
      'Request user confirmation in chat to report one or more Gmail threads as Spam and remove them from Inbox.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadIds: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_unsubscribe',
    description:
      'Parse List-Unsubscribe / List-Unsubscribe-Post headers for a sender and surface a confirmation card to execute RFC 8058 one-click POST unsubscribe or open the sender unsubscribe page.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        senderEmail: { type: Type.STRING, description: 'Sender email address to unsubscribe from.' },
      },
      required: ['senderEmail'],
    },
  },
];

const READ_TOOL_NAMES = new Set(READ_GMAIL_DECLARATIONS.map((d) => d.name!));
const ALL_GMAIL_TOOL_NAMES = new Set([
  ...READ_TOOL_NAMES,
  ...PROPOSE_GMAIL_DECLARATIONS.map((d) => d.name!),
]);

export function buildGmailFunctionDeclarations(
  permission: ServicePermissionLevel
): FunctionDeclaration[] {
  if (permission === 'read') {
    return READ_GMAIL_DECLARATIONS;
  }
  if (permission === 'propose_actions') {
    return [...READ_GMAIL_DECLARATIONS, ...PROPOSE_GMAIL_DECLARATIONS];
  }
  return [];
}

export function isGmailToolName(name: string): boolean {
  return ALL_GMAIL_TOOL_NAMES.has(name);
}

export function getGmailToolStatusLabel(name: string): string {
  switch (name) {
    case 'gmail_search_threads':
      return 'Searching Gmail threads…';
    case 'gmail_get_thread':
      return 'Reading full email thread…';
    case 'gmail_batch_get_messages':
      return 'Hydrating email messages…';
    case 'gmail_read_attachment':
      return 'Reading email attachment…';
    case 'gmail_compose_email':
      return 'Preparing email draft card…';
    case 'gmail_reply_email':
      return 'Preparing reply card…';
    case 'gmail_forward_email':
      return 'Preparing forward card…';
    case 'gmail_list_drafts':
      return 'Checking Gmail drafts…';
    case 'gmail_create_draft':
      return 'Saving Gmail draft…';
    case 'gmail_update_draft':
      return 'Updating Gmail draft…';
    case 'gmail_delete_draft':
      return 'Preparing draft deletion check…';
    case 'gmail_list_labels':
      return 'Listing Gmail labels…';
    case 'gmail_create_label':
      return 'Creating Gmail label…';
    case 'gmail_modify_thread_labels':
    case 'gmail_batch_modify_threads':
      return 'Updating Gmail labels…';
    case 'gmail_snooze_threads':
      return 'Snoozing email threads…';
    case 'gmail_trash_threads':
      return 'Preparing trash confirmation…';
    case 'gmail_mark_spam':
      return 'Preparing spam report confirmation…';
    case 'gmail_list_subscriptions':
      return 'Scanning mailbox subscriptions…';
    case 'gmail_unsubscribe':
      return 'Checking unsubscribe options…';
    default:
      return 'Working with Gmail…';
  }
}

export async function executeGmailToolCall(params: {
  deps: WorkspaceServerDeps;
  userId: string;
  userEmail: string;
  permission: ServicePermissionLevel;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{
  responsePayload: Record<string, unknown>;
  uiAction?: GmailUiAction;
}> {
  const { deps, userId, userEmail, permission, toolName, args } = params;

  if (permission === 'off') {
    return {
      responsePayload: { error: 'Gmail permission is disabled for this Soul.' },
    };
  }

  if (permission === 'read' && !READ_TOOL_NAMES.has(toolName)) {
    return {
      responsePayload: {
        error: `Tool "${toolName}" requires "Read & Propose" Gmail permission for this Soul.`,
      },
    };
  }

  try {
    switch (toolName) {
      case 'gmail_search_threads':
        return {
          responsePayload: await gmailSearchThreads(deps, userId, {
            query: typeof args.query === 'string' ? args.query : undefined,
            maxResults: typeof args.maxResults === 'number' ? args.maxResults : undefined,
            pageToken: typeof args.pageToken === 'string' ? args.pageToken : undefined,
          }),
        };

      case 'gmail_get_thread':
        return {
          responsePayload: await gmailGetThread(deps, userId, {
            threadId: String(args.threadId || ''),
          }),
        };

      case 'gmail_batch_get_messages':
        return {
          responsePayload: await gmailBatchGetMessages(deps, userId, {
            messageIds: Array.isArray(args.messageIds)
              ? args.messageIds.map((id) => String(id))
              : [],
          }),
        };

      case 'gmail_read_attachment':
        return {
          responsePayload: await gmailReadAttachment(deps, userId, {
            messageId: String(args.messageId || ''),
            attachmentId: String(args.attachmentId || ''),
          }),
        };

      case 'gmail_compose_email': {
        const res = await gmailComposeEmail({
          to: typeof args.to === 'string' ? args.to : undefined,
          cc: typeof args.cc === 'string' ? args.cc : undefined,
          bcc: typeof args.bcc === 'string' ? args.bcc : undefined,
          subject: typeof args.subject === 'string' ? args.subject : undefined,
          body: typeof args.body === 'string' ? args.body : undefined,
          attachments: Array.isArray(args.attachments)
            ? (args.attachments as GmailAttachmentInput[])
            : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_reply_email': {
        const res = await gmailReplyEmail(deps, userId, userEmail, {
          messageId: typeof args.messageId === 'string' ? args.messageId : undefined,
          threadId: typeof args.threadId === 'string' ? args.threadId : undefined,
          body: typeof args.body === 'string' ? args.body : undefined,
          replyAll: Boolean(args.replyAll),
          attachments: Array.isArray(args.attachments)
            ? (args.attachments as GmailAttachmentInput[])
            : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_forward_email': {
        const res = await gmailForwardEmail(deps, userId, {
          messageId: String(args.messageId || ''),
          to: typeof args.to === 'string' ? args.to : undefined,
          cc: typeof args.cc === 'string' ? args.cc : undefined,
          bcc: typeof args.bcc === 'string' ? args.bcc : undefined,
          forwardNote: typeof args.forwardNote === 'string' ? args.forwardNote : undefined,
          attachments: Array.isArray(args.attachments)
            ? (args.attachments as GmailAttachmentInput[])
            : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_list_drafts':
        return {
          responsePayload: await gmailListDrafts(deps, userId, {
            query: typeof args.query === 'string' ? args.query : undefined,
            maxResults: typeof args.maxResults === 'number' ? args.maxResults : undefined,
          }),
        };

      case 'gmail_create_draft':
        return {
          responsePayload: await gmailCreateDraft(deps, userId, userEmail, {
            to: typeof args.to === 'string' ? args.to : undefined,
            cc: typeof args.cc === 'string' ? args.cc : undefined,
            bcc: typeof args.bcc === 'string' ? args.bcc : undefined,
            subject: typeof args.subject === 'string' ? args.subject : undefined,
            body: typeof args.body === 'string' ? args.body : undefined,
            replyToMessageId:
              typeof args.replyToMessageId === 'string' ? args.replyToMessageId : undefined,
          }),
        };

      case 'gmail_update_draft':
        return {
          responsePayload: await gmailUpdateDraft(deps, userId, {
            draftId: String(args.draftId || ''),
            to: args.to !== undefined ? String(args.to) : undefined,
            cc: args.cc !== undefined ? String(args.cc) : undefined,
            bcc: args.bcc !== undefined ? String(args.bcc) : undefined,
            subject: args.subject !== undefined ? String(args.subject) : undefined,
            body: args.body !== undefined ? String(args.body) : undefined,
          }),
        };

      case 'gmail_delete_draft': {
        const res = await gmailDeleteDraft(deps, userId, {
          draftId: String(args.draftId || ''),
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_list_labels':
        return { responsePayload: await gmailListLabels(deps, userId) };

      case 'gmail_create_label':
        return {
          responsePayload: await gmailCreateLabel(deps, userId, {
            name: String(args.name || ''),
          }),
        };

      case 'gmail_modify_thread_labels':
        return {
          responsePayload: await gmailModifyThreadLabels(deps, userId, {
            threadId: String(args.threadId || ''),
            addLabelIds: Array.isArray(args.addLabelIds)
              ? args.addLabelIds.map((x) => String(x))
              : undefined,
            removeLabelIds: Array.isArray(args.removeLabelIds)
              ? args.removeLabelIds.map((x) => String(x))
              : undefined,
          }),
        };

      case 'gmail_batch_modify_threads':
        return {
          responsePayload: await gmailBatchModifyThreads(deps, userId, {
            threadIds: Array.isArray(args.threadIds)
              ? args.threadIds.map((x) => String(x))
              : [],
            addLabelIds: Array.isArray(args.addLabelIds)
              ? args.addLabelIds.map((x) => String(x))
              : undefined,
            removeLabelIds: Array.isArray(args.removeLabelIds)
              ? args.removeLabelIds.map((x) => String(x))
              : undefined,
          }),
        };

      case 'gmail_snooze_threads':
        return {
          responsePayload: await gmailSnoozeThreads(deps, userId, {
            threadIds: Array.isArray(args.threadIds)
              ? args.threadIds.map((x) => String(x))
              : [],
          }),
        };

      case 'gmail_trash_threads': {
        const res = await gmailTrashThreads(deps, userId, {
          threadIds: Array.isArray(args.threadIds)
            ? args.threadIds.map((x) => String(x))
            : [],
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_mark_spam': {
        const res = await gmailMarkSpam(deps, userId, {
          threadIds: Array.isArray(args.threadIds)
            ? args.threadIds.map((x) => String(x))
            : [],
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'gmail_list_subscriptions':
        return { responsePayload: await gmailListSubscriptions(deps, userId) };

      case 'gmail_unsubscribe': {
        const res = await gmailUnsubscribe(deps, userId, {
          senderEmail: String(args.senderEmail || ''),
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      default:
        return { responsePayload: { error: `Unknown Gmail tool "${toolName}".` } };
    }
  } catch (err) {
    if (err instanceof GmailInsufficientScopeError) {
      return {
        responsePayload: {
          error: 'INSUFFICIENT_GMAIL_SCOPE',
          requiredScope: err.requiredScope,
          message: err.message,
          instruction:
            'Tell the user that an extra Gmail permission (gmail.modify) is needed for organizing, deleting drafts, or trashing/spamming threads, and that they can click the upgrade button below.',
        },
        uiAction: {
          type: 'gmail_scope_upgrade',
          requiredScope: GMAIL_MODIFY_SCOPE,
          message: err.message,
        },
      };
    }
    return {
      responsePayload: {
        error: err instanceof Error ? err.message : 'Gmail tool execution failed.',
      },
    };
  }
}
