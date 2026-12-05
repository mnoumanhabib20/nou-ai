import type { ChatMessage, MessageBranch } from '../types';

export interface EditUserMessageResult {
  updatedMessages: ChatMessage[];
  historyForModel: ChatMessage[];
  didChange: boolean;
}

export interface SwitchBranchResult {
  updatedMessages: ChatMessage[];
  didSwitch: boolean;
}

function cloneMessageShallow(msg: ChatMessage): ChatMessage {
  return {
    ...msg,
    ...(msg.attachments ? { attachments: msg.attachments.map((a) => ({ ...a })) } : {}),
    ...(msg.generatedMedia
      ? { generatedMedia: msg.generatedMedia.map((m) => ({ ...m })) }
      : {}),
    ...(msg.branches
      ? {
          branches: msg.branches.map((b) => ({
            ...b,
            downstreamMessages: b.downstreamMessages.map(cloneMessageShallow),
          })),
        }
      : {}),
  };
}

/**
 * Edits a previously sent user message while preserving the current conversation
 * branch (user message text + all downstream messages) as a saved version,
 * then appends and activates the new edited version truncated right after that turn.
 */
export function editUserMessageWithBranch(params: {
  messages: ChatMessage[];
  messageId: string;
  newContent: string;
  learnedMemoryChanges?: ChatMessage['learnedMemoryChanges'];
  now?: number;
}): EditUserMessageResult {
  const { messages, messageId, newContent, learnedMemoryChanges, now = Date.now() } = params;
  const trimmed = newContent.trim();
  if (!trimmed) {
    return { updatedMessages: messages, historyForModel: messages, didChange: false };
  }

  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx < 0) {
    return { updatedMessages: messages, historyForModel: messages, didChange: false };
  }

  const target = messages[idx];
  if (target.role !== 'user') {
    return { updatedMessages: messages, historyForModel: messages, didChange: false };
  }

  const liveDownstream = messages.slice(idx + 1).map(cloneMessageShallow);
  const existingBranches: MessageBranch[] =
    target.branches && target.branches.length > 0
      ? target.branches.map((b) => ({
          ...b,
          downstreamMessages: b.downstreamMessages.map(cloneMessageShallow),
        }))
      : [
          {
            id: `branch-${target.createdAt}-0`,
            userContent: target.content,
            createdAt: target.createdAt,
            downstreamMessages: liveDownstream,
          },
        ];

  const currentActiveIdx = Math.min(
    Math.max(0, target.activeBranchIndex ?? 0),
    existingBranches.length - 1
  );

  existingBranches[currentActiveIdx] = {
    ...existingBranches[currentActiveIdx],
    userContent: target.content,
    downstreamMessages: liveDownstream,
  };

  const newBranchIndex = existingBranches.length;
  const newBranch: MessageBranch = {
    id: `branch-${now}-${newBranchIndex}`,
    userContent: trimmed,
    createdAt: now,
    downstreamMessages: [],
  };

  const nextBranches = [...existingBranches, newBranch];
  const updatedUserMessage: ChatMessage = {
    ...target,
    content: trimmed,
    learnedMemoryChanges:
      learnedMemoryChanges !== undefined
        ? learnedMemoryChanges
        : target.learnedMemoryChanges,
    branches: nextBranches,
    activeBranchIndex: newBranchIndex,
  };

  const updatedMessages = [...messages.slice(0, idx), updatedUserMessage];
  return {
    updatedMessages,
    historyForModel: updatedMessages,
    didChange: true,
  };
}

/**
 * Switches between saved versions/branches of an edited user message, saving
 * any follow-up conversation on the currently active branch before restoring
 * the target branch's message text and downstream replies.
 */
export function switchUserMessageBranch(params: {
  messages: ChatMessage[];
  messageId: string;
  targetIndex: number;
}): SwitchBranchResult {
  const { messages, messageId, targetIndex } = params;
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx < 0) {
    return { updatedMessages: messages, didSwitch: false };
  }

  const target = messages[idx];
  const branches = target.branches;
  if (!branches || branches.length <= 1) {
    return { updatedMessages: messages, didSwitch: false };
  }

  const currentIdx = Math.min(
    Math.max(0, target.activeBranchIndex ?? branches.length - 1),
    branches.length - 1
  );
  const clampedTargetIdx = Math.min(Math.max(0, targetIndex), branches.length - 1);
  if (clampedTargetIdx === currentIdx) {
    return { updatedMessages: messages, didSwitch: false };
  }

  const nextBranches = branches.map((b) => ({
    ...b,
    downstreamMessages: b.downstreamMessages.map(cloneMessageShallow),
  }));

  nextBranches[currentIdx] = {
    ...nextBranches[currentIdx],
    userContent: target.content,
    downstreamMessages: messages.slice(idx + 1).map(cloneMessageShallow),
  };

  const chosenBranch = nextBranches[clampedTargetIdx];
  const restoredUserMessage: ChatMessage = {
    ...target,
    content: chosenBranch.userContent,
    branches: nextBranches,
    activeBranchIndex: clampedTargetIdx,
  };

  const updatedMessages = [
    ...messages.slice(0, idx),
    restoredUserMessage,
    ...chosenBranch.downstreamMessages.map(cloneMessageShallow),
  ];

  return {
    updatedMessages,
    didSwitch: true,
  };
}
