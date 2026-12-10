import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage, Soul } from '../types/soul';
import { createEmptyMindMap } from './mindMapEngine';
import {
  buildChatPhotoPromptDirective,
  buildContextualChatPhotoPrompt,
  buildUnanchoredPhotoExcuse,
  detectUserPhotoRequest,
  extractChatPhotoDirective,
  stripChatPhotoTags,
  stripStreamingChatPhotoMarker,
} from './chatPhotoSynthesis';

function makeAnchorTestSoul(locked: boolean): Soul {
  const anchors = locked
    ? {
        front: 'https://example.com/a-front.webp',
        left: 'https://example.com/a-left.webp',
        right: 'https://example.com/a-right.webp',
        back: 'https://example.com/a-back.webp',
      }
    : undefined;

  return {
    id: 'soul_ava',
    name: 'Ava',
    tagline: 'Late-night sound designer',
    avatarUrl: 'https://example.com/ava.webp',
    pronouns: 'she/her',
    relationship: 'Close confidante and late-night creative partner',
    category: 'Companion',
    backstory: 'Produces ambient foley tracks in her loft.',
    keyMemories: '',
    responseDirective: '',
    exampleMessage: '',
    greeting: '',
    appearance: 'Chestnut wavy bob, hazel eyes, warm olive skin',
    interests: ['sound design', 'late-night espresso'],
    avatarConfig: {
      hairColor: '#5a3d2b',
      skinTone: '#d9a882',
      eyeColor: '#7a8a52',
      outfit: 'knit',
      accessory: 'none',
      room: 'loft',
      expression: 'neutral',
      portraitUrl: 'https://example.com/ava.webp',
      anchors,
      visualAnchorSpec: 'chestnut wavy bob hair, hazel eyes, warm olive skin, thin silver nose ring',
      visualSeed: 48291,
      anchorLocked: locked,
    },
    voiceName: 'Aoede',
    voiceStyle: 'Warm breathy alto',
    voiceLanguage: 'en-US',
    traits: [{ label: 'Observant', locked: true }],
    learnedContext: 'Shares midnight espresso routines.',
    sharedNotes: '',
    authorsNote: '',
    systemPromptOverride: '',
    dynamism: 0.7,
    mindMap: {
      ...createEmptyMindMap(),
      emotionalTrajectory: 'warm and playful late-night mood',
      relationshipDynamic: 'close, teasing, deeply comfortable confidante',
    },
    proactive: {
      actOnItsOwn: false,
      frequencyMinutes: 15,
      quietStart: '23:00',
      quietEnd: '07:00',
      sleepStart: '23:30',
      wakeTime: '07:30',
      directive: '',
      outreachDirective: '',
      allowVoiceNotes: false,
      voiceNoteFrequency: 'occasional',
      allowCalls: true,
      autoDiaryEnabled: true,
      googleCalendarSync: false,
    },
    createdAt: Date.now() - 86400_000,
    updatedAt: Date.now(),
  };
}

test('detectUserPhotoRequest recognizes natural photo requests and rejects negations', () => {
  assert.equal(detectUserPhotoRequest('hey send me a pic right now'), true);
  assert.equal(detectUserPhotoRequest('can i see a selfie of you?'), true);
  assert.equal(detectUserPhotoRequest('show me what you are wearing'), true);
  assert.equal(detectUserPhotoRequest('drop a quick fit check!'), true);

  assert.equal(detectUserPhotoRequest("please don't send me any pics right now"), false);
  assert.equal(detectUserPhotoRequest('no selfies, just text me back'), false);
  assert.equal(detectUserPhotoRequest('how did your studio session go today?'), false);
});

test('extractChatPhotoDirective and streaming strippers isolate clean captions and hints', () => {
  const raw = 'Just finished mixing on the couch. [[SEND_PHOTO: cozy sofa, warm lamp glow, soft smile]]';
  const parsed = extractChatPhotoDirective(raw);
  assert.equal(parsed.hasPhotoDirective, true);
  assert.equal(parsed.sceneHint, 'cozy sofa, warm lamp glow, soft smile');
  assert.equal(parsed.cleanText, 'Just finished mixing on the couch.');

  assert.equal(stripChatPhotoTags(raw), 'Just finished mixing on the couch.');
  assert.equal(
    stripStreamingChatPhotoMarker('Almost done [[SEND_PHO'),
    'Almost done'
  );
  assert.equal(
    stripStreamingChatPhotoMarker('Look at this [[SEND_PHOTO: neon alley]]'),
    'Look at this'
  );
});

test('buildContextualChatPhotoPrompt derives live context, mood, time lighting, and visual anchor lock', () => {
  const lockedSoul = makeAnchorTestSoul(true);
  const recentMessages: ChatMessage[] = [
    {
      id: 'm1',
      role: 'user',
      variants: ['Wait are you still working on that rainy vinyl loop?'],
      activeVariantIndex: 0,
      createdAt: Date.now() - 120_000,
    },
  ];

  const prompt = buildContextualChatPhotoPrompt({
    soul: lockedSoul,
    userMessage: 'send me a selfie from your desk',
    assistantCaption: 'Still at my mixing desk with cold tea.',
    sceneHint: 'late night studio desk, soft amber lamp',
    recentMessages,
    timeOfDayPhase: 'Late Night',
  });

  assert.ok(prompt.includes('chestnut wavy bob hair'));
  assert.ok(prompt.includes('late night studio desk, soft amber lamp'));
  assert.ok(prompt.includes('warm and playful late-night mood'));
  assert.ok(prompt.toLowerCase().includes('late-night') || prompt.toLowerCase().includes('lamp'));
  assert.ok(prompt.includes('close, teasing, deeply comfortable confidante'));
  assert.ok(prompt.includes('Still at my mixing desk with cold tea.'));
  assert.ok(!prompt.includes('[[SEND_PHOTO'));
});

test('buildChatPhotoPromptDirective & buildUnanchoredPhotoExcuse enforce 4-anchor completion', () => {
  const lockedDirective = buildChatPhotoPromptDirective({ soulName: 'Ava', anchorsLocked: true });
  assert.ok(lockedDirective.includes('[[SEND_PHOTO:'));

  const unlockedDirective = buildChatPhotoPromptDirective({ soulName: 'Ava', anchorsLocked: false });
  assert.ok(unlockedDirective.includes('NEVER output [[SEND_PHOTO]]'));
  assert.ok(unlockedDirective.includes('4 torso-up Visual Identity Anchors are NOT complete'));

  const excuse = buildUnanchoredPhotoExcuse({ name: 'Ava' });
  assert.ok(excuse.includes('4 Visual Identity Anchors'));
  assert.ok(excuse.includes('Soul Studio'));
});

test('UI cleanup & contextual chat photo enforcement are present across source files', () => {
  const root = path.resolve(process.cwd());

  // Standalone PortraitStudio / StudioSettingsView removed
  assert.equal(fs.existsSync(path.join(root, 'src/components/PortraitStudioModal.tsx')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/components/PortraitStudio.tsx')), false);
  assert.equal(fs.existsSync(path.join(root, 'src/components/StudioSettingsView.tsx')), false);

  // Manual Scene Studio removed from PortraitStudioPanel & ManualSoulEditor
  const panelSrc = fs.readFileSync(path.join(root, 'src/components/PortraitStudioPanel.tsx'), 'utf8');
  assert.equal(panelSrc.includes('handleGenerateScene'), false);
  assert.equal(panelSrc.includes('2.5D'), false);

  const editorSrc = fs.readFileSync(
    path.join(root, 'src/components/soulStudio/ManualSoulEditor.tsx'),
    'utf8'
  );
  assert.equal(editorSrc.includes('Scene Studio'), false);
  assert.ok(editorSrc.includes('Visuals & 4-Angle Anchors'));

  // Slash Shortcuts & 2.5D wording removed from EngineSettingsView & App & SoulStudioView
  const settingsSrc = fs.readFileSync(
    path.join(root, 'src/components/EngineSettingsView.tsx'),
    'utf8'
  );
  assert.equal(settingsSrc.includes('Slash Shortcuts'), false);
  assert.equal(settingsSrc.includes('2.5D'), false);

  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  assert.equal(appSrc.includes('ShortcutsCheatSheetModal'), false);
  assert.equal(appSrc.includes('PortraitStudio'), false);
  assert.equal(appSrc.includes('2.5D'), false);

  const studioSrc = fs.readFileSync(path.join(root, 'src/components/SoulStudioView.tsx'), 'utf8');
  assert.equal(studioSrc.includes("'portrait'"), false);
  assert.equal(studioSrc.includes('2.5D'), false);

  // ChatView removes (/ cmd) & BUILTIN_SLASH_COMMANDS and enforces isVisualAnchorComplete before chat_photo
  const chatSrc = fs.readFileSync(path.join(root, 'src/components/ChatView.tsx'), 'utf8');
  assert.equal(chatSrc.includes('BUILTIN_SLASH_COMMANDS'), false);
  assert.equal(chatSrc.includes('(/ cmd)'), false);
  assert.equal(chatSrc.includes('2.5D'), false);
  assert.ok(chatSrc.includes('isVisualAnchorComplete(speaker.avatarConfig)'));
  assert.ok(chatSrc.includes("mode: 'chat_photo'"));
  assert.ok(chatSrc.includes('uploadChatPhotoToStorage'));

  // server.ts supports chat_photo mode
  const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  assert.ok(serverSrc.includes("'chat_photo'"));
});
