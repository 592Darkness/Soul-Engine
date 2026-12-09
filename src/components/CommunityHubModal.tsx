import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Check, Copy, Globe, Heart, Plus, Search, Share2, Sparkles, Upload, X } from 'lucide-react';
import type { Soul } from '../types/soul';
import {
  fetchCommunitySouls,
  likeCommunitySoul,
  publishSoulToCommunity,
  trackCommunityDownload,
  type CommunityFeedItem,
} from '../services/geminiClient';
import {
  buildFullSoulUploadTemplate,
  importCharacterCardFile,
  type parseImportedCard,
} from '../utils/cardFormat';
import { SoulAvatar } from './SoulAvatar';

interface CommunityHubModalProps {
  open: boolean;
  userSouls: Soul[];
  authorName: string;
  onImportSoul: (soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onImportFullCard?: (payload: ReturnType<typeof parseImportedCard>) => void;
  onClose: () => void;
}

const CATEGORIES = ['All', 'Creative', 'Lifestyle', 'Productivity', 'Learning', 'Wellness'];

export function CommunityHubModal({
  open,
  userSouls,
  authorName,
  onImportSoul,
  onImportFullCard,
  onClose,
}: CommunityHubModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [items, setItems] = useState<CommunityFeedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [shareSoulId, setShareSoulId] = useState(userSouls[0]?.id || '');
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const cardInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (userSouls.length > 0 && !userSouls.some((s) => s.id === shareSoulId)) {
      setShareSoulId(userSouls[0].id);
    }
  }, [userSouls, shareSoulId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    fetchCommunitySouls(query, category)
      .then((res) => {
        if (active) setItems(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, query, category]);

  if (!open) return null;

  const handlePublish = async () => {
    const target = userSouls.find((s) => s.id === shareSoulId);
    if (!target) return;
    setPublishing(true);
    setNotice(null);
    try {
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = target;
      const published = await publishSoulToCommunity(
        `@${authorName.toLowerCase().replace(/\s+/g, '_')}`,
        rest
      );
      setItems((prev) => [published, ...prev]);
      setNotice(`Shared ${target.name} to the public community feed.`);
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const handleCardImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setNotice(null);
    try {
      const parsed = await importCharacterCardFile(file);
      if (onImportFullCard) {
        onImportFullCard(parsed);
      } else {
        onImportSoul(parsed.soul);
      }
      onClose();
    } catch (err) {
      setNotice((err as Error).message || 'Could not import Character Card V2 file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleCopyTemplate = async () => {
    setNotice(null);
    try {
      const json = JSON.stringify(buildFullSoulUploadTemplate(), null, 2);
      await navigator.clipboard.writeText(json);
      setCopiedTemplate(true);
      window.setTimeout(() => setCopiedTemplate(false), 2000);
    } catch {
      setNotice('Could not copy template to clipboard in this browser frame.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Community Discovery and Card Importer"
      className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-3xl max-h-full sm:max-h-[92dvh] rounded-t-3xl sm:rounded-2xl bg-[#F7F9FC] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] border border-[#E1E6F0] dark:border-[#272730] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-white dark:bg-[#121217] dark:border-[#272730] flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold flex items-center gap-2">
              <Globe className="w-5 h-5 text-[#D94A56]" />
              Community Feed & V2 Card Importer
            </h2>
            <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
              Discover community Souls, publish yours, or import .soul.json / V2 PNG cards
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close community directory"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-white/5"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search + Share + V2 Card Importer Bar */}
        <div className="p-4 border-b border-[#E1E6F0] dark:border-[#272730] space-y-3 bg-[#F1F4FA] dark:bg-[#0E0E11]">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#5F677A] dark:text-[#9898A6]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search published Souls by name, interest, or vibe..."
                className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-white dark:bg-[#16161B] pl-9 pr-3 text-xs text-[#111318] dark:text-[#F2F2F5] placeholder:text-[#5F677A]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => cardInputRef.current?.click()}
                className="min-h-[40px] px-3 rounded-xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#1C1C22] dark:text-[#F2F2F5] hover:border-[#D94A56] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5 text-[#D94A56]" />
                Import PNG/JSON
              </button>
              <button
                type="button"
                onClick={() => void handleCopyTemplate()}
                title="Copy full Soul upload JSON template covering all fields"
                className="min-h-[40px] px-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] hover:border-[#D94A56] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {copiedTemplate ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#D94A56]" />
                )}
                <span>{copiedTemplate ? 'Copied Template' : 'Copy JSON Template'}</span>
              </button>
              <input
                ref={cardInputRef}
                type="file"
                accept=".json,.png,application/json,image/png"
                onChange={handleCardImport}
                className="hidden"
              />
              {userSouls.length > 0 && (
                <>
                  <select
                    value={shareSoulId}
                    onChange={(e) => setShareSoulId(e.target.value)}
                    aria-label="Select Soul to share"
                    className="min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-white dark:bg-[#16161B] px-2.5 text-xs"
                  >
                    {userSouls.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handlePublish}
                    disabled={publishing || !shareSoulId}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    {publishing ? 'Sharing...' : 'Publish'}
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  category === cat
                    ? 'bg-[#D94A56] text-white'
                    : 'bg-white dark:bg-[#16161B] border border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {notice && <div className="text-xs text-[#C33B47] dark:text-[#D94A56] font-medium">{notice}</div>}
        </div>

        {/* Feed Grid */}
        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {loading ? (
            <div className="col-span-full py-10 text-center text-xs text-[#5F677A] dark:text-[#9898A6]">
              Loading community Souls...
            </div>
          ) : items.length === 0 ? (
            <div className="col-span-full py-12 text-center text-xs text-[#5F677A] dark:text-[#9898A6] space-y-2">
              <p className="font-medium text-[#111318] dark:text-[#D6D6DF]">No published Souls in this feed yet.</p>
              <p>Publish one of your own Souls above or import any .soul.json / V2 PNG card.</p>
            </div>
          ) : (
            items.map((item) => (
              <article
                key={item.id}
                className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-4 flex flex-col justify-between gap-3 shadow-xs"
              >
                <div className="flex items-start gap-3">
                  <SoulAvatar name={item.soul.name} src={item.soul.avatarUrl} size="md" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-semibold truncate">
                        {item.soul.name}
                      </h3>
                      {item.featured && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#C33B47] dark:text-[#D94A56] shrink-0">
                          <Sparkles className="w-3 h-3" />
                          Featured
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#5F677A] dark:text-[#9898A6] truncate">
                      {item.soul.tagline} · {item.author}
                    </p>
                    <p className="mt-2 text-xs text-[#3B4252] dark:text-[#C5C5D2] line-clamp-2 leading-relaxed">
                      {item.soul.backstory}
                    </p>
                  </div>
                </div>

                <div className="pt-2.5 border-t border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between text-xs">
                  <div className="flex items-center gap-3 text-[#5F677A] dark:text-[#9898A6]">
                    <button
                      type="button"
                      onClick={() => {
                        void likeCommunitySoul(item.id).then((nextCount) => {
                          setItems((prev) =>
                            prev.map((row) =>
                              row.id === item.id
                                ? { ...row, likes: nextCount ?? row.likes + 1 }
                                : row
                            )
                          );
                        });
                      }}
                      className="inline-flex items-center gap-1 hover:text-[#D94A56] transition-colors"
                      aria-label={`Like ${item.soul.name}`}
                    >
                      <Heart className="w-3.5 h-3.5" />
                      <span className="tabular-nums">{item.likes}</span>
                    </button>
                    <span className="tabular-nums">{item.downloads} adds</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void trackCommunityDownload(item.id);
                      onImportSoul(item.soul);
                      onClose();
                    }}
                    className="min-h-[36px] px-3.5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white font-semibold flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add to Roster
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
