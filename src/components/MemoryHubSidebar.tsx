import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Camera,
  ImagePlus,
  Loader2,
  Lock,
  Phone,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type ChatMessage,
  type JournalEntry,
  type MemoryCategory,
  type MemoryItem,
  type MemoryTier,
  type Soul,
  type SoulServicePermissions,
  type UserPersona,
} from '../types/soul';
import { resolveSoulPortraitStage } from '../data/starterPortraits';
import { uploadOrCompressPortrait } from '../utils/assetUpload';
import { stripChatPhotoTags } from '../utils/chatPhotoSynthesis';
import { stripVoiceNoteTags } from '../utils/voiceNoteTriggers';
import { HelpTip } from './HelpTip';
import { LivingPortraitStage } from './LivingPortraitStage';
import { MindMapInspector } from './MindMapInspector';
import { PermissionsMatrixPanel } from './PermissionsMatrixPanel';
import { SoulAvatar } from './SoulAvatar';

interface MemoryHubSidebarProps {
  soul: Soul | null;
  messages: ChatMessage[];
  memories: MemoryItem[];
  journals: JournalEntry[];
  personas: UserPersona[];
  activePersona: UserPersona;
  isConsolidating: boolean;
  onConsolidateNow: () => void;
  onResetMindMap: (soulId: string) => void;
  onAddMemory: (item: Omit<MemoryItem, 'id' | 'createdAt'>) => void;
  onToggleMemoryPin: (id: string) => void;
  onDeleteMemory: (id: string) => void;
  onGraduateMemories?: (soulId: string, memoryIds?: string[]) => void;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onUpdateSoulPermissions?: (soulId: string, patch: Partial<SoulServicePermissions>) => void;
  onInspectRawContext?: (soul: Soul) => void;
  onSelectPersona: (id: string) => void;
  onOpenCall: () => void;
  onOpenSoulEditor: (soul: Soul) => void;
  onCloseMobile?: () => void;
}

export const MemoryHubSidebar: React.FC<MemoryHubSidebarProps> = ({
  soul,
  messages,
  memories,
  journals,
  personas,
  activePersona,
  isConsolidating,
  onConsolidateNow,
  onResetMindMap,
  onAddMemory,
  onToggleMemoryPin,
  onDeleteMemory,
  onGraduateMemories,
  onUpdateSoulPatch,
  onUpdateSoulPermissions,
  onInspectRawContext,
  onSelectPersona,
  onOpenCall,
  onOpenSoulEditor,
  onCloseMobile,
}) => {
  const [identityTab, setIdentityTab] = useState<'mindmap' | 'access' | 'backstory' | 'keys' | 'persona'>('mindmap');
  const [memQuery, setMemQuery] = useState('');
  const [newMemText, setNewMemText] = useState('');
  const [newMemTier, setNewMemTier] = useState<MemoryTier>('long');
  const [newMemCat, setNewMemCat] = useState<MemoryCategory>('fact');
  const [uploadingPortrait, setUploadingPortrait] = useState(false);
  const [portraitUploadError, setPortraitUploadError] = useState<string | null>(null);
  const drawerPortraitInputRef = useRef<HTMLInputElement | null>(null);

  const stageInfo = useMemo(() => resolveSoulPortraitStage(soul), [soul]);

  const handleDrawerPortraitUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !soul) return;
    e.target.value = '';
    setPortraitUploadError(null);
    setUploadingPortrait(true);
    try {
      const result = await uploadOrCompressPortrait(file, { soulId: soul.id });
      onUpdateSoulPatch(soul.id, {
        avatarUrl: result.url,
        avatarConfig: {
          ...soul.avatarConfig,
          portraitUrl: result.url,
        },
      });
    } catch (err) {
      setPortraitUploadError(
        err instanceof Error ? err.message : 'Could not upload portrait.'
      );
    } finally {
      setUploadingPortrait(false);
    }
  };

  const activeCount = useMemo(() => {
    if (!soul) return 0;
    return memories.filter(
      (m) => m.soulId === soul.id && m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary'
    ).length;
  }, [memories, soul]);

  const settledGraduationCount = useMemo(() => {
    if (!soul) return 0;
    const now = Date.now();
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    return memories.filter(
      (m) =>
        m.soulId === soul.id &&
        !m.pinned &&
        (m.tier === 'long' || m.tier === 'cascaded') &&
        now - m.createdAt >= SEVEN_DAYS_MS
    ).length;
  }, [memories, soul]);

  const soulMemories = useMemo(() => {
    if (!soul) return [];
    const list = memories.filter(
      (m) => m.soulId === soul.id && m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary'
    );
    if (!memQuery.trim()) return list;
    const q = memQuery.toLowerCase();
    return list.filter(
      (m) => m.summary.toLowerCase().includes(q) || m.tier.toLowerCase().includes(q)
    );
  }, [memories, soul, memQuery]);

  const galleryMedia = useMemo(() => {
    if (!soul) return [];
    const msgMedia = messages
      .filter((m) => m.imageUrl || m.videoUrl)
      .map((m) => ({
        id: m.id,
        type: m.videoUrl ? ('video' as const) : ('image' as const),
        url: m.videoUrl || m.imageUrl || '',
        caption: stripChatPhotoTags(stripVoiceNoteTags(m.variants[m.activeVariantIndex] || '')) || 'Captured moment',
      }))
      .reverse();
    const journalPhotos = journals
      .filter((j) => (j.soulId === soul.id || j.soulId === 'global') && j.photoUrl)
      .map((j) => ({
        id: j.id,
        type: 'image' as const,
        url: j.photoUrl || '',
        caption: j.title,
      }));
    return [...msgMedia, ...journalPhotos].slice(0, 12);
  }, [messages, journals, soul]);

  const handleAddMemorySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemText.trim() || !soul) return;
    onAddMemory({
      soulId: soul.id,
      summary: newMemText.trim(),
      category: newMemCat,
      tier: newMemTier,
      importance: 3,
      pinned: true,
    });
    setNewMemText('');
  };

  return (
    <div className="h-full flex flex-col bg-[#F1F4FA] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5">
          <Brain className="w-4 h-4 text-[#D94A56]" />
          <span className="font-display text-sm font-semibold">Soul Inspector</span>
          <HelpTip
            title="Soul Inspector"
            body="View this Soul's cumulative 6-layer Mind Map, core traits, multi-tier memories, and shared media gallery."
            align="right"
          />
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close Soul inspector"
            className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {!soul ? (
        <div className="flex-1 flex items-center justify-center p-6 text-center text-xs text-[#5F677A] dark:text-[#9898A6]">
          Create or select a Soul to inspect their 6-layer Mind Map, memories, and living portrait.
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 sm:p-3.5 space-y-3 sm:space-y-4">
          <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-3 sm:p-3.5 space-y-3">
            {/* Live Portrait Stage Card */}
            <div className="relative h-52 w-full rounded-xl overflow-hidden border border-[#E1E6F0] dark:border-[#272730] bg-[#0B0B0F]">
              <LivingPortraitStage
                name={soul.name}
                portraitSrc={stageInfo.portraitSrc}
                fallbackSrc={stageInfo.starterPreset.imageSrc}
                accentColor={stageInfo.accentColor}
                eyeY={stageInfo.eyeY}
                mouthY={stageInfo.mouthY}
                interactive
                className="h-full w-full"
              />
              <div className="absolute inset-x-2.5 bottom-2.5 z-10 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[#F2F2F5] truncate">
                  {stageInfo.isCustomPortrait
                    ? 'Custom Portrait'
                    : stageInfo.starterPreset.label}
                </span>
                <button
                  type="button"
                  onClick={() => drawerPortraitInputRef.current?.click()}
                  disabled={uploadingPortrait}
                  className="px-2.5 py-1 rounded-lg bg-[#16161B]/90 border border-[#272730] hover:border-[#D94A56] text-[11px] font-semibold text-[#F2F2F5] flex items-center gap-1 shrink-0"
                >
                  {uploadingPortrait ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <ImagePlus className="w-3 h-3 text-[#D94A56]" />
                  )}
                  <span>{uploadingPortrait ? 'Saving…' : 'Upload'}</span>
                </button>
                <input
                  ref={drawerPortraitInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  onChange={handleDrawerPortraitUpload}
                  className="hidden"
                />
              </div>
            </div>
            {portraitUploadError && (
              <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
                {portraitUploadError}
              </p>
            )}

            <div className="flex items-start gap-3">
              <SoulAvatar name={soul.name} src={stageInfo.portraitSrc} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <h3 className="font-display text-sm font-semibold truncate">{soul.name}</h3>
                  <button
                    type="button"
                    onClick={() => onOpenSoulEditor(soul)}
                    className="text-[11px] font-semibold text-[#D94A56] hover:underline shrink-0"
                  >
                    Edit Soul
                  </button>
                </div>
                <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                  {soul.tagline}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {soul.traits.map((t, idx) => (
                    <span
                      key={idx}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium ${
                        t.locked
                          ? 'bg-[#D94A56]/12 text-[#C33B47] dark:bg-[#D94A56]/15 dark:text-[#D94A56]'
                          : 'bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#5F677A] dark:text-[#9898A6]'
                      }`}
                    >
                      {t.locked && <Lock className="w-2.5 h-2.5" />}
                      {t.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-5 gap-0.5 rounded-xl bg-[#F4F6FB] dark:bg-[#16161B] p-0.5 text-[11px]">
              {(
                [
                  ['mindmap', 'Mind'],
                  ['access', 'Access'],
                  ['backstory', 'Bio'],
                  ['keys', 'Notes'],
                  ['persona', 'You'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setIdentityTab(k)}
                  className={`px-1 py-1.5 rounded-lg font-medium truncate transition-colors ${
                    identityTab === k
                      ? 'bg-white dark:bg-[#1C1C22] text-[#111318] dark:text-[#F2F2F5]'
                      : 'text-[#5F677A] dark:text-[#9898A6]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {identityTab === 'mindmap' && (
              <MindMapInspector
                soulName={soul.name}
                mindMap={soul.mindMap}
                isConsolidating={isConsolidating}
                onConsolidateNow={onConsolidateNow}
                onResetMindMap={() => onResetMindMap(soul.id)}
              />
            )}

            {identityTab === 'access' && (
              <PermissionsMatrixPanel
                compact
                soulName={soul.name}
                permissions={{
                  ...DEFAULT_SOUL_PERMISSIONS,
                  ...(soul.permissions || {}),
                }}
                onChange={(key, level) => {
                  if (onUpdateSoulPermissions) {
                    onUpdateSoulPermissions(soul.id, { [key]: level });
                  } else {
                    onUpdateSoulPatch(soul.id, {
                      permissions: {
                        ...DEFAULT_SOUL_PERMISSIONS,
                        ...(soul.permissions || {}),
                        [key]: level,
                      },
                    });
                  }
                }}
                onBatchChange={(updates) => {
                  if (onUpdateSoulPermissions) {
                    onUpdateSoulPermissions(soul.id, updates);
                  } else {
                    onUpdateSoulPatch(soul.id, {
                      permissions: {
                        ...DEFAULT_SOUL_PERMISSIONS,
                        ...(soul.permissions || {}),
                        ...updates,
                      },
                    });
                  }
                }}
                onInspectRawContext={
                  onInspectRawContext ? () => onInspectRawContext(soul) : undefined
                }
              />
            )}

            {identityTab === 'backstory' && (
              <p className="text-[11px] leading-relaxed text-[#3B4252] dark:text-[#C5C5D2]">
                {soul.backstory || 'No backstory set yet.'}
              </p>
            )}

            {identityTab === 'keys' && (
              <div className="space-y-2 text-[11px]">
                <textarea
                  rows={3}
                  value={soul.keyMemories}
                  onChange={(e) => onUpdateSoulPatch(soul.id, { keyMemories: e.target.value })}
                  aria-label="Key Core Memories"
                  className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-transparent p-2"
                />
                <div>
                  <span className="text-[10px] text-[#5F677A] dark:text-[#9898A6] block mb-1">Author&apos;s Note</span>
                  <input
                    type="text"
                    value={soul.authorsNote}
                    onChange={(e) => onUpdateSoulPatch(soul.id, { authorsNote: e.target.value })}
                    placeholder="Scene direction injected into replies..."
                    className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1"
                  />
                </div>
              </div>
            )}

            {identityTab === 'persona' && (
              <div className="space-y-2 text-[11px]">
                <div className="flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-[#D94A56]" />
                  <select
                    value={activePersona.id}
                    onChange={(e) => onSelectPersona(e.target.value)}
                    aria-label="Switch active user persona"
                    className="flex-1 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1 font-medium"
                  >
                    {personas.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.pronouns})
                      </option>
                    ))}
                  </select>
                </div>
                <p className="text-[#5F677A] dark:text-[#9898A6] leading-snug">
                  {activePersona.bio || 'No persona bio set.'}
                </p>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold flex items-center gap-1">
                Live Memory Stream ({activeCount})
                <HelpTip
                  title="Multi-Tier Memory & Lore Graduation"
                  body="Short-term context cascades into medium-term summaries, long-term semantic facts, and keyword-triggered Lorebooks."
                  align="right"
                />
              </span>
              <div className="flex items-center gap-1.5">
                {onGraduateMemories && (
                  <button
                    type="button"
                    onClick={() => {
                      if (soul) onGraduateMemories(soul.id);
                    }}
                    title={
                      settledGraduationCount > 0
                        ? `Graduate ${settledGraduationCount} settled memories (>7 days) to Lorebooks`
                        : 'Graduate Old Memories (>7 days) to keyword Lorebooks'
                    }
                    aria-label="Graduate Old Memories"
                    className="px-2 py-1 rounded-lg border border-[#D94A56]/40 bg-[#D94A56]/10 text-[#D94A56] hover:bg-[#D94A56]/20 text-[10px] font-semibold flex items-center gap-1 transition-colors"
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>Graduate Old</span>
                    {settledGraduationCount > 0 && (
                      <span className="px-1 rounded-full bg-[#D94A56] text-white text-[9px] font-bold">
                        {settledGraduationCount}
                      </span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onConsolidateNow}
                  disabled={isConsolidating}
                  className="px-2.5 py-1 rounded-lg bg-[#D94A56]/15 text-[#D94A56] text-[10px] font-semibold flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3" />
                  {isConsolidating ? 'Syncing...' : 'Consolidate'}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] p-2 text-[11px] space-y-1">
              <div className="text-[10px] font-semibold text-[#D94A56]">Learned Context</div>
              <p className="text-[#3B4252] dark:text-[#C5C5D2] leading-snug">
                {soul.learnedContext || 'Consolidate chat turns to build long-term learned context.'}
              </p>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5F677A] dark:text-[#9898A6]" />
              <input
                type="search"
                value={memQuery}
                onChange={(e) => setMemQuery(e.target.value)}
                placeholder="Filter medium, long, or cascaded..."
                aria-label="Search memory stream"
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-transparent pl-8 pr-2.5 py-1.5 text-[11px]"
              />
            </div>

            <form onSubmit={handleAddMemorySubmit} className="space-y-1.5">
              <div className="flex gap-1">
                <input
                  type="text"
                  value={newMemText}
                  onChange={(e) => setNewMemText(e.target.value)}
                  placeholder="Pin a new memory fact..."
                  className="flex-1 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1 text-[11px]"
                />
                <button
                  type="submit"
                  disabled={!newMemText.trim()}
                  aria-label="Add pinned memory"
                  className="px-2 py-1 rounded-lg bg-[#D94A56] text-white disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 text-[10px]">
                <select
                  value={newMemTier}
                  onChange={(e) => setNewMemTier(e.target.value as MemoryTier)}
                  aria-label="Memory tier"
                  className="rounded-md border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-0.5"
                >
                  <option value="long">Long-Term</option>
                  <option value="medium">Medium-Term</option>
                  <option value="cascaded">Cascaded</option>
                </select>
                <select
                  value={newMemCat}
                  onChange={(e) => setNewMemCat(e.target.value as MemoryCategory)}
                  aria-label="Memory category"
                  className="rounded-md border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-0.5"
                >
                  <option value="fact">Fact</option>
                  <option value="preference">Preference</option>
                  <option value="episode">Episode</option>
                  <option value="relationship">Relationship</option>
                </select>
              </div>
            </form>

            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
              {soulMemories.map((m) => (
                <div
                  key={m.id}
                  className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] p-2 text-[11px] space-y-1"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px] text-[#5F677A] dark:text-[#9898A6]">
                    <span
                      className={`uppercase tracking-wide font-semibold ${
                        m.tier === 'archived_lorebook' || m.tier === 'rolled_into_diary'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-[#D94A56]'
                      }`}
                    >
                      {m.tier === 'archived_lorebook'
                        ? 'graduated lorebook'
                        : m.tier === 'rolled_into_diary'
                          ? 'rolled into diary'
                          : m.tier} · {m.category}
                    </span>
                    <div className="flex items-center gap-1">
                      {m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary' && onGraduateMemories && (
                        <button
                          type="button"
                          onClick={() => {
                            if (soul) onGraduateMemories(soul.id, [m.id]);
                          }}
                          title="Convert to Lorebook"
                          aria-label={`Convert to Lorebook: ${m.summary.slice(0, 20)}`}
                          className="text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] p-0.5 transition-colors"
                        >
                          <BookOpen className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onToggleMemoryPin(m.id)}
                        aria-label="Toggle memory pin"
                        className={m.pinned ? 'text-[#D94A56]' : 'text-[#5F677A] dark:text-[#9898A6]'}
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(m.id)}
                        aria-label="Delete memory"
                        className="text-[#5F677A] dark:text-[#9898A6] hover:text-red-500 dark:hover:text-red-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <p className="leading-snug">{m.summary}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-3 sm:p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-[#D94A56]" />
                Visual Gallery &amp; Voice
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => onOpenSoulEditor(soul)}
                className="min-h-[36px] px-2.5 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] hover:border-[#D94A56] font-semibold flex items-center justify-center gap-1.5"
              >
                <ImagePlus className="w-3.5 h-3.5 text-[#D94A56]" />
                Edit Look &amp; Soul
              </button>
              <button
                type="button"
                onClick={() => onOpenCall()}
                className="min-h-[36px] px-2.5 rounded-xl bg-[#D94A56] text-white font-semibold flex items-center justify-center gap-1.5"
              >
                <Phone className="w-3.5 h-3.5" />
                Voice Call
              </button>
            </div>

            {galleryMedia.length === 0 ? (
              <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] text-center py-3">
                Shared chat photos &amp; journal images appear here.
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {galleryMedia.map((item) => (
                  <div
                    key={item.id}
                    title={item.caption}
                    className="aspect-square rounded-xl overflow-hidden border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B]"
                  >
                    {item.type === 'video' ? (
                      <video
                        src={item.url}
                        muted
                        loop
                        autoPlay
                        playsInline
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <img src={item.url} alt={item.caption} className="h-full w-full object-cover" />
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
