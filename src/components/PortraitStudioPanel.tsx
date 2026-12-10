import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  Grid2x2,
  ImagePlus,
  Loader2,
  Lock,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { AnchorAngle, Soul, SoulVisualAnchors } from '../types/soul';
import {
  STARTER_PORTRAITS,
  matchStarterPortraitForSoul,
} from '../data/starterPortraits';
import {
  analyzeSoulVisualAnchors,
  completeSoulVisualAnchors,
  generateFreeAiPortrait,
  generateProfileAndAnchors,
} from '../services/geminiClient';
import {
  convertPortraitToJpegDataUrl,
  extract2x2TurnaroundQuadrants,
  uploadOrCompressPortrait,
  uploadPortraitDataUrl,
  uploadSoulAnchorImage,
  type TurnaroundQuadrantCrop,
} from '../utils/assetUpload';
import { buildSmartPortraitPrompt } from '../utils/portraitPrompt';
import {
  ANCHOR_ANGLES,
  ANCHOR_ANGLE_LABELS,
  TURNAROUND_QUADRANT_LABELS,
  TURNAROUND_QUADRANT_ORDER,
  buildExternalTurnaroundPrompt,
  countFilledAnchors,
  createDefaultTurnaroundAssignments,
  deriveDeterministicVisualSeed,
  hasAllFourAnchors,
  isVisualAnchorComplete,
  resolveAnchorsFromTurnaroundMap,
  swapTurnaroundQuadrantAngle,
  type TurnaroundQuadrantId,
} from '../utils/visualAnchor';
import { HelpTip } from './HelpTip';

export type PortraitTab = 'upload' | 'scene' | 'presets';

const FREE_AI_MODELS = [
  { id: '@cf/black-forest-labs/flux-1-schnell', label: 'Flux.1 Schnell (Fast)' },
  { id: '@cf/stabilityai/stable-diffusion-xl-base-1.0', label: 'SDXL 1.0 (Detailed)' },
] as const;

const SDXL_MODEL_ID = '@cf/stabilityai/stable-diffusion-xl-base-1.0';

interface StagedTurnaroundSheet {
  crops: Record<TurnaroundQuadrantId, TurnaroundQuadrantCrop>;
  assignments: Record<TurnaroundQuadrantId, AnchorAngle>;
  selectedQuadrant: TurnaroundQuadrantId | null;
}

export const PortraitStudioPanel: React.FC<{
  soul: Soul;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  compact?: boolean;
  /** Optional persisted database ID sent to ownership-checked AI endpoints; pass '' for unsaved new drafts. */
  requestSoulId?: string;
  hideAppearanceCard?: boolean;
  initialTab?: PortraitTab;
}> = ({
  soul,
  onUpdateSoulPatch,
  compact = false,
  requestSoulId,
  hideAppearanceCard = false,
  initialTab = 'upload',
}) => {
  const portraitFileRef = useRef<HTMLInputElement | null>(null);
  const turnaroundSheetRef = useRef<HTMLInputElement | null>(null);
  const angleFileRefs = useRef<Partial<Record<AnchorAngle, HTMLInputElement | null>>>({});

  const [activeTab, setActiveTab] = useState<PortraitTab>(initialTab);
  const [uploading, setUploading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [savingGenerated, setSavingGenerated] = useState(false);
  const [anchorBusyLabel, setAnchorBusyLabel] = useState<string | null>(null);
  const [copiedTurnaround, setCopiedTurnaround] = useState(false);
  const [useFrontImg2Img, setUseFrontImg2Img] = useState(false);
  const [stagedSheet, setStagedSheet] = useState<StagedTurnaroundSheet | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [promptText, setPromptText] = useState(() => buildSmartPortraitPrompt(soul));
  const [promptDirty, setPromptDirty] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(FREE_AI_MODELS[0].id);
  const [generatedPreview, setGeneratedPreview] = useState<{
    dataUrl: string;
    modelUsed?: string;
    seed?: number;
  } | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setPromptDirty(false);
    setPromptText(buildSmartPortraitPrompt(soul));
    setGeneratedPreview(null);
    setStagedSheet(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    setAnchorBusyLabel(null);
    setCopiedTurnaround(false);
  }, [soul.id]);

  useEffect(() => {
    if (!promptDirty) {
      setPromptText(buildSmartPortraitPrompt(soul));
    }
  }, [soul.appearance, soul.tagline, soul.traits, soul.category, soul.pronouns, promptDirty]);

  useEffect(() => {
    return () => {
      generateAbortRef.current?.abort();
    };
  }, []);

  const customPortraitUrl = (soul.avatarConfig?.portraitUrl || soul.avatarUrl || '').trim();
  const activeStarter = matchStarterPortraitForSoul(soul);
  const previewSrc = customPortraitUrl || activeStarter.imageSrc;

  const anchors: SoulVisualAnchors = soul.avatarConfig?.anchors || {};
  const filledAnchorCount = countFilledAnchors(anchors);
  const allFourPresent = hasAllFourAnchors(anchors);
  const visualAnchorSpec = (soul.avatarConfig?.visualAnchorSpec || '').trim();
  const anchorLocked = isVisualAnchorComplete(soul.avatarConfig);
  const effectiveSeed =
    soul.avatarConfig?.visualSeed ?? deriveDeterministicVisualSeed(soul.id || soul.name);

  const storageSoulKey = (soul.id || soul.name || 'draft').trim() || 'draft';
  const apiSoulId =
    requestSoulId !== undefined ? requestSoulId.trim() || undefined : soul.id?.trim() || undefined;

  const traitLabels = Array.isArray(soul.traits)
    ? soul.traits
        .map((t) => (typeof t === 'string' ? t : t?.label || '').trim())
        .filter(Boolean)
    : [];

  const isBusy = uploading || generating || savingGenerated || Boolean(anchorBusyLabel);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setErrorMsg(null);
    setSuccessMsg(null);
    setUploading(true);
    try {
      const result = await uploadOrCompressPortrait(file, { soulId: storageSoulKey });
      onUpdateSoulPatch(soul.id, {
        avatarUrl: result.url,
        avatarConfig: {
          ...soul.avatarConfig,
          portraitUrl: result.url,
        },
      });
      setSuccessMsg(
        result.storage === 'supabase'
          ? 'Profile portrait uploaded. Complete the 4 studio anchors below to unlock Scene generation.'
          : 'Profile portrait saved locally. Complete the 4 studio anchors below to unlock Scene generation.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not upload profile picture.');
    } finally {
      setUploading(false);
    }
  };

  const handleClear = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    onUpdateSoulPatch(soul.id, {
      avatarUrl: '',
      avatarConfig: {
        ...soul.avatarConfig,
        portraitUrl: undefined,
      },
    });
  };

  const handleSelectStarterPreset = (presetId: string) => {
    const preset = STARTER_PORTRAITS.find((p) => p.id === presetId);
    if (!preset) return;
    setErrorMsg(null);
    onUpdateSoulPatch(soul.id, {
      avatarUrl: '',
      avatarConfig: {
        ...soul.avatarConfig,
        starterPortraitId: preset.id,
        portraitUrl: undefined,
        eyeY: preset.eyeY,
        mouthY: preset.mouthY,
      },
    });
    setSuccessMsg(`Applied "${preset.label}" starter portrait.`);
  };

  // Flow A: One-click Generate separate Profile Picture + 4 Torso-Up Studio Anchors from Soul info
  const handleGenerateProfileAndAnchors = async () => {
    generateAbortRef.current?.abort();
    const ac = new AbortController();
    generateAbortRef.current = ac;

    setErrorMsg(null);
    setSuccessMsg(null);
    setStagedSheet(null);
    setAnchorBusyLabel('Generating profile portrait + 4 torso-up studio anchors…');

    try {
      const generated = await generateProfileAndAnchors({
        soulId: apiSoulId,
        soulName: soul.name,
        appearance: soul.appearance,
        tagline: soul.tagline,
        traits: traitLabels,
        prompt: buildSmartPortraitPrompt(soul),
        model: selectedModel,
        steps: 4,
        visualSeed: soul.avatarConfig?.visualSeed,
        signal: ac.signal,
      });

      setAnchorBusyLabel('Uploading profile portrait and 4 anchor views to storage…');

      const [profileUpload, frontUpload, leftUpload, rightUpload, backUpload] =
        await Promise.all([
          uploadPortraitDataUrl(generated.profile.dataUrl, { soulId: storageSoulKey }),
          uploadSoulAnchorImage(generated.anchors.front.dataUrl, {
            soulId: storageSoulKey,
            angle: 'front',
          }),
          uploadSoulAnchorImage(generated.anchors.left.dataUrl, {
            soulId: storageSoulKey,
            angle: 'left',
          }),
          uploadSoulAnchorImage(generated.anchors.right.dataUrl, {
            soulId: storageSoulKey,
            angle: 'right',
          }),
          uploadSoulAnchorImage(generated.anchors.back.dataUrl, {
            soulId: storageSoulKey,
            angle: 'back',
          }),
        ]);

      const nextAnchors: SoulVisualAnchors = {
        front: frontUpload.url,
        left: leftUpload.url,
        right: rightUpload.url,
        back: backUpload.url,
      };

      onUpdateSoulPatch(soul.id, {
        avatarUrl: profileUpload.url,
        avatarConfig: {
          ...soul.avatarConfig,
          portraitUrl: profileUpload.url,
          anchors: nextAnchors,
          visualAnchorSpec: generated.visualAnchorSpec,
          visualSeed: generated.visualSeed,
          anchorLocked: true,
        },
      });

      setGeneratedPreview(null);
      setSuccessMsg(
        `Profile photo + all 4 studio anchors locked with Seed #${generated.visualSeed}. Scene tab is unlocked.`
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Could not generate profile and 4 visual anchors.'
        );
      }
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  // Flow B1: Auto-generate all 4 anchors from user's uploaded custom portrait (keeps custom profile portrait intact)
  const handleAutoGenerateAnchorsFromPortrait = async () => {
    const refPortrait = customPortraitUrl || anchors.front;
    if (!refPortrait) {
      setErrorMsg('Upload a custom portrait first before auto-generating its 4 anchors.');
      return;
    }

    generateAbortRef.current?.abort();
    const ac = new AbortController();
    generateAbortRef.current = ac;

    setErrorMsg(null);
    setSuccessMsg(null);
    setStagedSheet(null);
    setAnchorBusyLabel('Analyzing custom portrait…');

    try {
      const convertedPortrait = await convertPortraitToJpegDataUrl(refPortrait);
      const portraitPayload =
        convertedPortrait || (refPortrait.startsWith('data:image/') ? refPortrait : undefined);

      let resolvedSpec = (soul.avatarConfig?.visualAnchorSpec || '').trim();
      let resolvedSeed =
        soul.avatarConfig?.visualSeed ??
        deriveDeterministicVisualSeed(apiSoulId || soul.name || refPortrait);
      let usedFallbackSpec = false;

      try {
        const analyzed = await analyzeSoulVisualAnchors({
          soulId: apiSoulId,
          soulName: soul.name,
          appearance: soul.appearance,
          bio: soul.backstory,
          tagline: soul.tagline,
          traits: traitLabels,
          visualSeed: soul.avatarConfig?.visualSeed,
          portrait: portraitPayload,
          signal: ac.signal,
        });
        if (analyzed.visualAnchorSpec?.trim()) {
          resolvedSpec = analyzed.visualAnchorSpec.trim();
        }
        if (analyzed.visualSeed) {
          resolvedSeed = analyzed.visualSeed;
        }
        if (analyzed.fallbackUsed) {
          usedFallbackSpec = true;
        }
      } catch (analyzeErr) {
        if ((analyzeErr as Error).name === 'AbortError' || ac.signal.aborted) {
          throw analyzeErr;
        }
        console.warn(
          '[PortraitStudio] Anchor analysis failed, falling back to existing appearance/bio text:',
          analyzeErr
        );
        usedFallbackSpec = true;
        if (!resolvedSpec) {
          resolvedSpec =
            (soul.appearance || '').trim() ||
            (soul.backstory || '').trim() ||
            (soul.tagline || '').trim() ||
            buildSmartPortraitPrompt(soul);
        }
      }

      setAnchorBusyLabel('Generating 4 studio anchors…');

      const completed = await completeSoulVisualAnchors({
        soulId: apiSoulId,
        soulName: soul.name,
        appearance: soul.appearance,
        tagline: soul.tagline,
        traits: traitLabels,
        visualAnchorSpec: resolvedSpec,
        visualSeed: resolvedSeed,
        portraitImage: portraitPayload,
        angles: [...ANCHOR_ANGLES],
        model: SDXL_MODEL_ID,
        steps: 4,
        signal: ac.signal,
      });

      setAnchorBusyLabel('Uploading 4 generated anchors to storage…');

      const uploadedEntries = await Promise.all(
        ANCHOR_ANGLES.map(async (angle) => {
          const item = completed.anchors[angle];
          if (!item?.dataUrl) {
            throw new Error(`Missing generated ${angle} anchor view.`);
          }
          const uploaded = await uploadSoulAnchorImage(item.dataUrl, {
            soulId: storageSoulKey,
            angle,
          });
          return [angle, uploaded.url] as const;
        })
      );

      const nextAnchors = Object.fromEntries(uploadedEntries) as SoulVisualAnchors;

      onUpdateSoulPatch(soul.id, {
        avatarConfig: {
          ...soul.avatarConfig,
          anchors: nextAnchors,
          visualAnchorSpec: completed.visualAnchorSpec || resolvedSpec,
          visualSeed: completed.visualSeed || resolvedSeed,
          anchorLocked: true,
        },
      });

      setSuccessMsg(
        usedFallbackSpec
          ? 'All 4 studio anchors generated using appearance notes and locked. Profile portrait preserved.'
          : 'All 4 studio anchors generated and locked. Profile portrait preserved.'
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Could not auto-generate 4 visual anchors from portrait.'
        );
      }
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  // Flow B2: Copy prompt for external AI turnaround generator (Nano Banana / Gemini / Midjourney)
  const handleCopyExternalTurnaroundPrompt = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    let promptToCopy = '';

    const buildLocalPrompt = () => {
      return buildExternalTurnaroundPrompt({
        soulName: soul.name,
        appearance: soul.appearance || soul.backstory,
        visualAnchorSpec,
        traits: traitLabels,
      });
    };

    try {
      const refImage = customPortraitUrl || anchors.front;
      if (!visualAnchorSpec) {
        setAnchorBusyLabel('Analyzing custom portrait…');
        try {
          const convertedPortrait = refImage
            ? await convertPortraitToJpegDataUrl(refImage)
            : null;
          const portraitPayload =
            convertedPortrait ||
            (refImage && refImage.startsWith('data:image/') ? refImage : undefined);

          const analyzed = await analyzeSoulVisualAnchors({
            soulId: apiSoulId,
            soulName: soul.name,
            appearance: soul.appearance,
            bio: soul.backstory,
            tagline: soul.tagline,
            traits: traitLabels,
            visualSeed: soul.avatarConfig?.visualSeed,
            portrait: portraitPayload,
          });
          promptToCopy = analyzed.externalTurnaroundPrompt || buildLocalPrompt();
          if (analyzed.visualAnchorSpec) {
            onUpdateSoulPatch(soul.id, {
              avatarConfig: {
                ...soul.avatarConfig,
                visualAnchorSpec: analyzed.visualAnchorSpec,
                visualSeed: analyzed.visualSeed,
              },
            });
          }
        } catch (apiErr) {
          console.warn(
            '[PortraitStudio] Remote turnaround analysis failed, using instant local fallback:',
            apiErr
          );
          promptToCopy = buildLocalPrompt();
        }
      } else {
        promptToCopy = buildLocalPrompt();
      }

      if (!promptToCopy) {
        promptToCopy = buildLocalPrompt();
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(promptToCopy);
      }
      setCopiedTurnaround(true);
      setSuccessMsg('Turnaround prompt copied to clipboard');
      setTimeout(() => setCopiedTurnaround(false), 2500);
    } catch (err) {
      try {
        promptToCopy = buildLocalPrompt();
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(promptToCopy);
        }
        setCopiedTurnaround(true);
        setSuccessMsg('Turnaround prompt copied to clipboard');
        setTimeout(() => setCopiedTurnaround(false), 2500);
      } catch {
        setErrorMsg(
          err instanceof Error ? err.message : 'Could not prepare turnaround sheet prompt.'
        );
      }
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  // Flow B3 Step 1: Slice 2x2 turnaround image locally and stage quadrants with TL Front / TR Left / BL Right / BR Back + swap option
  const handleSelectTurnaroundSheet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setErrorMsg(null);
    setSuccessMsg(null);
    setAnchorBusyLabel('Slicing 2x2 turnaround sheet on canvas…');

    try {
      const crops = await extract2x2TurnaroundQuadrants(file);
      setStagedSheet({
        crops,
        assignments: createDefaultTurnaroundAssignments(),
        selectedQuadrant: null,
      });
      setSuccessMsg(
        '2x2 turnaround cropped. Review or swap any quadrant below, then click Confirm & Lock 4 Anchors.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not crop 2x2 turnaround sheet.'
      );
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  const handleAssignQuadrantAngle = (
    quadrant: TurnaroundQuadrantId,
    nextAngle: AnchorAngle
  ) => {
    setStagedSheet((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        assignments: swapTurnaroundQuadrantAngle(prev.assignments, quadrant, nextAngle),
        selectedQuadrant: null,
      };
    });
  };

  const handleClickQuadrantForSwap = (quadrant: TurnaroundQuadrantId) => {
    setStagedSheet((prev) => {
      if (!prev) return prev;
      if (!prev.selectedQuadrant) {
        return { ...prev, selectedQuadrant: quadrant };
      }
      if (prev.selectedQuadrant === quadrant) {
        return { ...prev, selectedQuadrant: null };
      }
      const targetAngle = prev.assignments[quadrant];
      return {
        ...prev,
        assignments: swapTurnaroundQuadrantAngle(
          prev.assignments,
          prev.selectedQuadrant,
          targetAngle
        ),
        selectedQuadrant: null,
      };
    });
  };

  // Flow B3 Step 2: Confirm & upload mapped quadrants to soul-assets and lock with Gemini Vision
  const handleConfirmStagedTurnaround = async () => {
    if (!stagedSheet) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setAnchorBusyLabel('Uploading 4 mapped anchor quadrants to storage…');

    try {
      const mappedCrops = resolveAnchorsFromTurnaroundMap(
        stagedSheet.crops,
        stagedSheet.assignments
      );

      const [frontRes, leftRes, rightRes, backRes] = await Promise.all([
        uploadSoulAnchorImage(mappedCrops.front.blob, { soulId: storageSoulKey, angle: 'front' }),
        uploadSoulAnchorImage(mappedCrops.left.blob, { soulId: storageSoulKey, angle: 'left' }),
        uploadSoulAnchorImage(mappedCrops.right.blob, { soulId: storageSoulKey, angle: 'right' }),
        uploadSoulAnchorImage(mappedCrops.back.blob, { soulId: storageSoulKey, angle: 'back' }),
      ]);

      const nextAnchors: SoulVisualAnchors = {
        front: frontRes.url,
        left: leftRes.url,
        right: rightRes.url,
        back: backRes.url,
      };

      setAnchorBusyLabel('Analyzing all 4 angles with Gemini Vision…');
      let resolvedSpec = (soul.avatarConfig?.visualAnchorSpec || '').trim();
      let resolvedSeed =
        soul.avatarConfig?.visualSeed ??
        deriveDeterministicVisualSeed(apiSoulId || soul.name || 'turnaround');
      let usedFallbackSpec = false;

      try {
        const analyzed = await analyzeSoulVisualAnchors({
          soulId: apiSoulId,
          soulName: soul.name,
          appearance: soul.appearance,
          bio: soul.backstory,
          tagline: soul.tagline,
          traits: traitLabels,
          visualSeed: soul.avatarConfig?.visualSeed,
          anchors: {
            front: mappedCrops.front.dataUrl,
            left: mappedCrops.left.dataUrl,
            right: mappedCrops.right.dataUrl,
            back: mappedCrops.back.dataUrl,
          },
        });
        if (analyzed.visualAnchorSpec?.trim()) {
          resolvedSpec = analyzed.visualAnchorSpec.trim();
        }
        if (analyzed.visualSeed) {
          resolvedSeed = analyzed.visualSeed;
        }
        if (analyzed.fallbackUsed) {
          usedFallbackSpec = true;
        }
      } catch (analyzeErr) {
        console.warn(
          '[PortraitStudio] Turnaround anchor analysis failed, using appearance/bio fallback:',
          analyzeErr
        );
        usedFallbackSpec = true;
      }

      if (!resolvedSpec) {
        usedFallbackSpec = true;
        resolvedSpec =
          (soul.appearance || '').trim() ||
          (soul.backstory || '').trim() ||
          (soul.tagline || '').trim() ||
          buildSmartPortraitPrompt(soul);
      }

      onUpdateSoulPatch(soul.id, {
        avatarConfig: {
          ...soul.avatarConfig,
          anchors: nextAnchors,
          visualAnchorSpec: resolvedSpec,
          visualSeed: resolvedSeed,
          anchorLocked: true,
        },
      });

      setStagedSheet(null);
      setSuccessMsg(
        usedFallbackSpec
          ? '2x2 turnaround anchors uploaded and locked using appearance notes.'
          : '2x2 turnaround anchors uploaded and locked with Gemini Vision.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not upload and verify 2x2 turnaround anchors.'
      );
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  const analyzeAndLockFourAnchors = async (candidateAnchors: SoulVisualAnchors) => {
    if (!hasAllFourAnchors(candidateAnchors)) return;
    setAnchorBusyLabel('Analyzing all 4 anchor views with Gemini Vision…');
    const convertedEntries = await Promise.all(
      ANCHOR_ANGLES.map(async (angle) => {
        const raw = candidateAnchors[angle];
        if (!raw) return [angle, undefined] as const;
        const converted = await convertPortraitToJpegDataUrl(raw);
        return [angle, converted || (raw.startsWith('data:image/') ? raw : undefined)] as const;
      })
    );
    const payloadAnchors = Object.fromEntries(
      convertedEntries.filter(([, value]) => Boolean(value))
    ) as SoulVisualAnchors;

    let resolvedSpec = (soul.avatarConfig?.visualAnchorSpec || '').trim();
    let resolvedSeed =
      soul.avatarConfig?.visualSeed ??
      deriveDeterministicVisualSeed(apiSoulId || soul.name || candidateAnchors.front || 'anchors');
    let usedFallbackSpec = false;

    try {
      const analyzed = await analyzeSoulVisualAnchors({
        soulId: apiSoulId,
        soulName: soul.name,
        appearance: soul.appearance,
        bio: soul.backstory,
        tagline: soul.tagline,
        traits: traitLabels,
        visualSeed: soul.avatarConfig?.visualSeed,
        anchors: Object.keys(payloadAnchors).length > 0 ? payloadAnchors : undefined,
      });
      if (analyzed.visualAnchorSpec?.trim()) {
        resolvedSpec = analyzed.visualAnchorSpec.trim();
      }
      if (analyzed.visualSeed) {
        resolvedSeed = analyzed.visualSeed;
      }
      if (analyzed.fallbackUsed) {
        usedFallbackSpec = true;
      }
    } catch (analyzeErr) {
      console.warn(
        '[PortraitStudio] 4-anchor analysis failed, using appearance/bio fallback:',
        analyzeErr
      );
      usedFallbackSpec = true;
    }

    if (!resolvedSpec) {
      usedFallbackSpec = true;
      resolvedSpec =
        (soul.appearance || '').trim() ||
        (soul.backstory || '').trim() ||
        (soul.tagline || '').trim() ||
        buildSmartPortraitPrompt(soul);
    }

    onUpdateSoulPatch(soul.id, {
      avatarConfig: {
        ...soul.avatarConfig,
        anchors: candidateAnchors,
        visualAnchorSpec: resolvedSpec,
        visualSeed: resolvedSeed,
        anchorLocked: true,
      },
    });
    setSuccessMsg(
      usedFallbackSpec
        ? 'All 4 visual anchors locked using appearance notes.'
        : 'All 4 visual anchors analyzed and locked.'
    );
  };

  const handleUploadSingleAnchor = async (
    angle: AnchorAngle,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setErrorMsg(null);
    setSuccessMsg(null);
    setAnchorBusyLabel(`Uploading ${ANCHOR_ANGLE_LABELS[angle]} anchor…`);

    try {
      const uploaded = await uploadSoulAnchorImage(file, {
        soulId: storageSoulKey,
        angle,
      });

      const nextAnchors: SoulVisualAnchors = {
        ...anchors,
        [angle]: uploaded.url,
      };

      if (hasAllFourAnchors(nextAnchors)) {
        onUpdateSoulPatch(soul.id, {
          avatarConfig: {
            ...soul.avatarConfig,
            anchors: nextAnchors,
            anchorLocked: false,
          },
        });
        await analyzeAndLockFourAnchors(nextAnchors);
      } else {
        onUpdateSoulPatch(soul.id, {
          avatarConfig: {
            ...soul.avatarConfig,
            anchors: nextAnchors,
            anchorLocked: false,
          },
        });
        setSuccessMsg(
          `Saved ${ANCHOR_ANGLE_LABELS[angle]} anchor (${countFilledAnchors(nextAnchors)}/4 complete).`
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Could not upload ${ANCHOR_ANGLE_LABELS[angle]} anchor.`
      );
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  const handleRemoveSingleAnchor = (angle: AnchorAngle) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    const nextAnchors: SoulVisualAnchors = { ...anchors };
    delete nextAnchors[angle];
    onUpdateSoulPatch(soul.id, {
      avatarConfig: {
        ...soul.avatarConfig,
        anchors: Object.keys(nextAnchors).length > 0 ? nextAnchors : undefined,
        anchorLocked: false,
      },
    });
  };

  const handleReanalyzeAnchors = async () => {
    if (!allFourPresent) {
      setErrorMsg('Upload all 4 torso-up anchor views before locking identity.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await analyzeAndLockFourAnchors(anchors);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not analyze anchor views.'
      );
    } finally {
      setAnchorBusyLabel(null);
    }
  };

  const handleGenerateScene = async () => {
    if (!anchorLocked) {
      setErrorMsg('Complete all 4 torso-up visual anchors below before generating Soul scenes.');
      return;
    }
    const clean = promptText.trim();
    if (!clean) {
      setErrorMsg('Enter a scene prompt before generating.');
      return;
    }
    generateAbortRef.current?.abort();
    const ac = new AbortController();
    generateAbortRef.current = ac;

    setErrorMsg(null);
    setSuccessMsg(null);
    setGenerating(true);
    try {
      const res = await generateFreeAiPortrait({
        prompt: clean,
        soulId: apiSoulId,
        soulName: soul.name,
        model: useFrontImg2Img ? SDXL_MODEL_ID : selectedModel,
        steps: 4,
        anchorConfig: {
          anchors: soul.avatarConfig?.anchors,
          visualAnchorSpec: soul.avatarConfig?.visualAnchorSpec,
          visualSeed: soul.avatarConfig?.visualSeed,
          anchorLocked: soul.avatarConfig?.anchorLocked,
        },
        useFrontAnchorImg2Img: useFrontImg2Img,
        signal: ac.signal,
      });
      setGeneratedPreview({
        dataUrl: res.dataUrl,
        modelUsed: res.modelUsed,
        seed: res.visualSeed,
      });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Scene generation failed.');
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadGeneratedScene = () => {
    if (!generatedPreview?.dataUrl) return;
    const a = document.createElement('a');
    a.href = generatedPreview.dataUrl;
    const safeName = (soul.name || 'soul').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    a.download = `${safeName}-scene.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleApplyGeneratedAsProfile = async () => {
    if (!generatedPreview?.dataUrl) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSavingGenerated(true);
    try {
      const uploaded = await uploadPortraitDataUrl(generatedPreview.dataUrl, {
        soulId: storageSoulKey,
      });
      onUpdateSoulPatch(soul.id, {
        avatarUrl: uploaded.url,
        avatarConfig: {
          ...soul.avatarConfig,
          portraitUrl: uploaded.url,
        },
      });
      setSuccessMsg(
        uploaded.storage === 'supabase'
          ? 'Profile portrait updated in cloud storage (4 studio anchors preserved).'
          : 'Profile portrait updated (4 studio anchors preserved).'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save generated profile photo.');
    } finally {
      setSavingGenerated(false);
    }
  };

  return (
    <div className={compact || hideAppearanceCard ? 'space-y-4' : 'grid grid-cols-1 lg:grid-cols-2 gap-5'}>
      {/* Profile Picture + Scene Tab Card */}
      <div
        className={`rounded-2xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#16161B] p-4 sm:p-5 space-y-4 ${
          hideAppearanceCard ? 'w-full' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
            Profile Picture &amp; Scene Studio
          </h3>
          <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#9898A6]">
            WebP (&lt;180 KB)
          </span>
        </div>

        {/* Separate Active Profile Picture Preview */}
        <div className="flex items-center gap-4">
          <div className="h-20 w-20 sm:h-24 sm:w-24 rounded-2xl overflow-hidden border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#1C1C22] shrink-0">
            {previewSrc ? (
              <img
                src={previewSrc}
                alt={`${soul.name} profile portrait`}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="h-full w-full flex items-center justify-center text-xl font-bold text-[#D94A56]">
                {(soul.name || 'S').slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="text-sm font-semibold text-[#111318] dark:text-[#F2F2F5] truncate">
              {soul.name || 'New Soul'}
            </div>
            <p className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E] leading-snug">
              {customPortraitUrl
                ? 'Separate profile photo shown in chat headers & cards alongside your 4 studio anchors.'
                : `Using "${activeStarter.label}" built-in preset.`}
            </p>
            {customPortraitUrl && (
              <button
                type="button"
                onClick={handleClear}
                className="px-2.5 py-1.5 rounded-lg border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-rose-600 dark:border-[#272730] dark:bg-[#0E0E11] text-[11px] font-medium dark:text-[#9898A6] dark:hover:text-red-400 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove Custom Photo</span>
              </button>
            )}
          </div>
        </div>

        {/* Studio Switcher Tabs: Upload / Scene / Presets */}
        <div
          role="tablist"
          aria-label="Portrait studio sections"
          className="grid grid-cols-3 gap-1.5 rounded-xl border border-[#E1E6F0] bg-white p-1 dark:border-[#272730] dark:bg-[#0E0E11]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'upload'}
            onClick={() => setActiveTab('upload')}
            className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'upload'
                ? 'bg-[#D94A56] text-white'
                : 'text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]'
            }`}
          >
            <ImagePlus className="w-3.5 h-3.5 shrink-0" />
            <span>Upload</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'scene'}
            onClick={() => setActiveTab('scene')}
            className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'scene'
                ? 'bg-[#D94A56] text-white'
                : 'text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5 shrink-0" />
            <span>Scene</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'presets'}
            onClick={() => setActiveTab('presets')}
            className={`px-2.5 py-2 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'presets'
                ? 'bg-[#D94A56] text-white'
                : 'text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]'
            }`}
          >
            <Palette className="w-3.5 h-3.5 shrink-0" />
            <span>Presets</span>
          </button>
        </div>

        {/* Tab 1: Upload Custom Photo & Flow A Generator */}
        {activeTab === 'upload' && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => portraitFileRef.current?.click()}
                disabled={isBusy}
                className="px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-2 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {uploading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ImagePlus className="w-3.5 h-3.5" />
                )}
                <span>{uploading ? 'Processing…' : 'Upload Portrait'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleGenerateProfileAndAnchors()}
                disabled={isBusy}
                className="px-3.5 py-2 rounded-xl border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {anchorBusyLabel ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56]" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                )}
                <span>Generate Profile + 4 Anchors</span>
              </button>
              <input
                ref={portraitFileRef}
                type="file"
                accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                onChange={handleUpload}
                className="hidden"
              />
            </div>

            <input
              type="url"
              value={customPortraitUrl.startsWith('data:') ? '' : customPortraitUrl}
              onChange={(e) => {
                const nextUrl = e.target.value;
                onUpdateSoulPatch(soul.id, {
                  avatarUrl: nextUrl,
                  avatarConfig: {
                    ...soul.avatarConfig,
                    portraitUrl: nextUrl.trim() || undefined,
                  },
                });
              }}
              placeholder="Or paste custom profile portrait HTTPS URL…"
              aria-label="Profile portrait URL"
              className="w-full min-h-[38px] rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#0E0E11] px-3 text-xs dark:text-[#F2F2F5] dark:placeholder:text-[#686878] focus:outline-none focus:border-[#D94A56]"
            />

            <p className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E] leading-relaxed">
              Bring your own photo (Flow B) or generate a separate profile portrait and all 4 studio anchors from {soul.name || 'this Soul'}&apos;s bio details (Flow A).
            </p>
          </div>
        )}

        {/* Tab 2: Dedicated Identity-Locked Scene Generator */}
        {activeTab === 'scene' && (
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`cf-scene-prompt-${soul.id}`}
                className="text-[11px] font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]"
              >
                Scene Prompt (Identity Auto-Locked)
              </label>
              <button
                type="button"
                onClick={() => {
                  setPromptDirty(false);
                  setPromptText(buildSmartPortraitPrompt(soul));
                }}
                className="text-[11px] font-medium text-[#D94A56] hover:underline flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Refresh from traits</span>
              </button>
            </div>

            <textarea
              id={`cf-scene-prompt-${soul.id}`}
              rows={3}
              value={promptText}
              onChange={(e) => {
                setPromptDirty(true);
                setPromptText(e.target.value);
              }}
              placeholder="Describe the scene, candid framing, lighting, setting, and mood..."
              className="w-full rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#0E0E11] p-3 text-xs leading-relaxed dark:text-[#F2F2F5] dark:placeholder:text-[#686878] focus:outline-none focus:border-[#D94A56]"
            />

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Scene image model"
                value={useFrontImg2Img ? SDXL_MODEL_ID : selectedModel}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedModel(val);
                  if (val !== SDXL_MODEL_ID) {
                    setUseFrontImg2Img(false);
                  }
                }}
                className="min-h-[38px] rounded-xl border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] px-2.5 text-xs font-medium focus:outline-none focus:border-[#D94A56]"
              >
                {FREE_AI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void handleGenerateScene()}
                disabled={isBusy || !anchorLocked || !promptText.trim()}
                title={
                  anchorLocked
                    ? 'Generate an anchor-locked scene using visualAnchorSpec and deterministic seed'
                    : 'Complete all 4 studio anchors first'
                }
                className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {generating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Lock className="w-3.5 h-3.5" />
                )}
                <span>{generating ? 'Generating Scene…' : 'Generate Locked Scene'}</span>
              </button>
            </div>

            {anchorLocked ? (
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-[11px] text-[#5F677A] dark:text-[#9898A6] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={useFrontImg2Img}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setUseFrontImg2Img(checked);
                      if (checked) {
                        setSelectedModel(SDXL_MODEL_ID);
                      }
                    }}
                    className="rounded border-[#D9E0EC] text-[#D94A56] focus:ring-[#D94A56]"
                  />
                  <span>Condition generation using Front studio anchor (SDXL img2img)</span>
                </label>
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    Identity Lock Active ·{' '}
                  </span>
                  <span className="font-mono tabular-nums">Seed #{effectiveSeed}</span>
                  {visualAnchorSpec ? (
                    <span className="block mt-0.5 line-clamp-2 text-[11px]">
                      {visualAnchorSpec}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[11px] text-amber-800 dark:text-amber-300 space-y-2">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    Complete all 4 torso-up studio anchors ({filledAnchorCount}/4) below before generating scenes.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleGenerateProfileAndAnchors()}
                  disabled={isBusy}
                  className="px-3 py-1.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Generate Profile + 4 Anchors</span>
                </button>
              </div>
            )}

            {generatedPreview && (
              <div className="rounded-xl border border-[#D9E0EC] bg-white dark:border-[#272730] dark:bg-[#0E0E11] p-3 flex flex-col sm:flex-row sm:items-center gap-3">
                <img
                  src={generatedPreview.dataUrl}
                  alt={`Generated locked scene for ${soul.name}`}
                  className="h-28 w-28 rounded-xl object-cover border border-[#E1E6F0] dark:border-[#272730] shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#111318] dark:text-[#F2F2F5]">
                      Identity-Locked Scene Ready
                    </span>
                    {generatedPreview.seed && (
                      <span className="text-[10px] font-mono tabular-nums text-[#5F677A] dark:text-[#8E8E9E]">
                        #{generatedPreview.seed}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                    Download your scene or optionally apply it as {soul.name}&apos;s profile photo without altering the 4 studio anchors.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadGeneratedScene}
                      className="px-3 py-1.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Scene</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApplyGeneratedAsProfile()}
                      disabled={savingGenerated || generating}
                      className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                    >
                      {savingGenerated ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5 text-[#D94A56]" />
                      )}
                      <span>{savingGenerated ? 'Saving…' : 'Set as Profile Photo'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Built-in Starter Presets */}
        {activeTab === 'presets' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            {STARTER_PORTRAITS.map((preset) => {
              const isSelected = !customPortraitUrl && activeStarter.id === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectStarterPreset(preset.id)}
                  className={`group rounded-xl border p-1.5 text-left transition-all ${
                    isSelected
                      ? 'border-[#D94A56] bg-[#D94A56]/10'
                      : 'border-[#E1E6F0] bg-white hover:border-[#D94A56]/60 dark:border-[#272730] dark:bg-[#0E0E11]'
                  }`}
                >
                  <div className="aspect-square w-full rounded-lg overflow-hidden bg-[#121217] mb-1.5">
                    <img
                      src={preset.imageSrc}
                      alt={preset.label}
                      className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-200"
                    />
                  </div>
                  <div className="text-[11px] font-semibold text-[#111318] dark:text-[#F2F2F5] truncate">
                    {preset.label}
                  </div>
                  <div className="text-[10px] text-[#5F677A] dark:text-[#8E8E9E] truncate">
                    {preset.vibe}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {anchorBusyLabel && (
          <div className="flex items-center gap-2 text-xs text-[#D94A56] font-medium">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>{anchorBusyLabel}</span>
          </div>
        )}
        {errorMsg && (
          <p role="alert" className="text-xs text-rose-600 dark:text-red-400 font-medium">
            {errorMsg}
          </p>
        )}
        {successMsg && !errorMsg && (
          <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
            {successMsg}
          </p>
        )}
      </div>

      {/* Physical Appearance Card (hidden if ManualSoulEditor renders its own appearance block) */}
      {!hideAppearanceCard && (
        <div className="rounded-2xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#16161B] p-4 sm:p-5 space-y-3 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label
                htmlFor={`appearance-${soul.id}`}
                className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]"
              >
                Physical Appearance &amp; Aesthetic
              </label>
              <HelpTip
                title="Aesthetic Description"
                body="Shapes how this Soul describes themselves, their clothing, hair, style, and pre-fills Free AI profile & 4-angle anchor prompts."
              />
            </div>
            <textarea
              id={`appearance-${soul.id}`}
              rows={compact ? 3 : 6}
              value={soul.appearance || ''}
              onChange={(e) => onUpdateSoulPatch(soul.id, { appearance: e.target.value })}
              placeholder="e.g. Dark wavy hair, amber eyes, olive skin undertone, sharp jawline, charcoal ribbed knit sweater, silver ring..."
              className="w-full rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#0E0E11] p-3 text-xs sm:text-sm leading-relaxed dark:text-[#F2F2F5] dark:placeholder:text-[#686878] focus:outline-none focus:border-[#D94A56]"
            />
          </div>

          <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
            Updates save automatically to {soul.name}&apos;s profile and guide the 4-angle Visual Anchor generator.
          </p>
        </div>
      )}

      {/* Visual Identity Anchors (4/4 Required) Card */}
      <div
        className={`rounded-2xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#16161B] p-4 sm:p-5 space-y-4 ${
          compact || hideAppearanceCard ? '' : 'lg:col-span-2'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
              Visual Identity Anchors (4/4 Required)
            </h3>
            <span className="text-xs font-mono tabular-nums font-semibold text-[#111318] dark:text-[#F2F2F5]">
              {filledAnchorCount}/4
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#8E8E9E]">
              Seed #{effectiveSeed}
            </span>
            {anchorLocked ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Locked &amp; Verified</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Incomplete — Scene Gen Locked</span>
              </span>
            )}
          </div>
        </div>

        <p className="text-xs text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
          All 4 torso-up studio turnaround views (Front, Left Side, Right Side, Back) and the extracted physical spec are required to lock {soul.name || 'this Soul'}&apos;s identity for the Scene generator. Your primary Profile Picture above stays independent.
        </p>

        {/* Flow A & Flow B Quick Turnaround Action Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {customPortraitUrl ? (
            <button
              type="button"
              onClick={() => void handleAutoGenerateAnchorsFromPortrait()}
              disabled={isBusy}
              className="px-3 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Auto-Generate 4 Anchors</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleGenerateProfileAndAnchors()}
              disabled={isBusy}
              className="px-3 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Generate Profile + 4 Anchors</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopyExternalTurnaroundPrompt()}
            disabled={isBusy}
            className="px-3 py-2 rounded-xl border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            {copiedTurnaround ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#D94A56]" />
            )}
            <span>
              {copiedTurnaround ? 'Copied Turnaround Prompt' : 'Copy Prompt for External AI'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => turnaroundSheetRef.current?.click()}
            disabled={isBusy}
            className="px-3 py-2 rounded-xl border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <Grid2x2 className="w-3.5 h-3.5 text-[#D94A56]" />
            <span>Upload 2x2 Turnaround Sheet</span>
          </button>

          <input
            ref={turnaroundSheetRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            onChange={handleSelectTurnaroundSheet}
            className="hidden"
          />

          {allFourPresent && (
            <button
              type="button"
              onClick={() => void handleReanalyzeAnchors()}
              disabled={isBusy}
              className="px-3 py-2 rounded-xl border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#D94A56]" />
              <span>{anchorLocked ? 'Re-Analyze & Refresh Spec' : 'Analyze & Lock 4/4'}</span>
            </button>
          )}
        </div>

        {/* Interactive 2x2 Turnaround Sheet Crop Preview & Quadrant Swap Reviewer */}
        {stagedSheet && (
          <div className="rounded-xl border border-[#D94A56]/50 bg-white dark:bg-[#0E0E11] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-[#D94A56] shrink-0" />
                <span className="text-xs font-semibold text-[#111318] dark:text-[#F2F2F5]">
                  Review 2x2 Turnaround Crops (Swap if Needed)
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setStagedSheet((prev) =>
                    prev
                      ? {
                          ...prev,
                          assignments: createDefaultTurnaroundAssignments(),
                          selectedQuadrant: null,
                        }
                      : prev
                  )
                }
                disabled={isBusy}
                className="text-[11px] font-medium text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Default Order</span>
              </button>
            </div>

            <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
              Default mapping: Top-Left → Front, Top-Right → Left Side, Bottom-Left → Right Side, Bottom-Right → Back. Click two tiles to swap them or pick an angle per panel.
            </p>

            <div className="grid grid-cols-2 gap-2.5 max-w-md">
              {TURNAROUND_QUADRANT_ORDER.map((quadrant) => {
                const crop = stagedSheet.crops[quadrant];
                const assignedAngle = stagedSheet.assignments[quadrant];
                const isSelectedForSwap = stagedSheet.selectedQuadrant === quadrant;
                return (
                  <div
                    key={quadrant}
                    className={`rounded-xl border p-2 space-y-2 transition-colors ${
                      isSelectedForSwap
                        ? 'border-[#D94A56] bg-[#D94A56]/10'
                        : 'border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#16161B]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-[#5F677A] dark:text-[#8E8E9E]">
                      <span>{TURNAROUND_QUADRANT_LABELS[quadrant]}</span>
                      <span className="font-semibold text-[#111318] dark:text-[#F2F2F5]">
                        {ANCHOR_ANGLE_LABELS[assignedAngle]}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleClickQuadrantForSwap(quadrant)}
                      title={
                        stagedSheet.selectedQuadrant
                          ? isSelectedForSwap
                            ? 'Cancel swap selection'
                            : `Swap with ${TURNAROUND_QUADRANT_LABELS[stagedSheet.selectedQuadrant]}`
                          : 'Click to select for swapping with another quadrant'
                      }
                      className="block aspect-square w-full rounded-lg overflow-hidden border border-[#E1E6F0] dark:border-[#272730] focus:outline-none focus:ring-2 focus:ring-[#D94A56]"
                    >
                      <img
                        src={crop.dataUrl}
                        alt={`${TURNAROUND_QUADRANT_LABELS[quadrant]} quadrant mapped to ${ANCHOR_ANGLE_LABELS[assignedAngle]}`}
                        className="h-full w-full object-cover"
                      />
                    </button>

                    <select
                      aria-label={`Assign angle for ${TURNAROUND_QUADRANT_LABELS[quadrant]} quadrant`}
                      value={assignedAngle}
                      onChange={(e) =>
                        handleAssignQuadrantAngle(quadrant, e.target.value as AnchorAngle)
                      }
                      disabled={isBusy}
                      className="w-full min-h-[30px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#F2F2F5] px-2 text-[11px] font-medium focus:outline-none focus:border-[#D94A56]"
                    >
                      {ANCHOR_ANGLES.map((angleOption) => (
                        <option key={angleOption} value={angleOption}>
                          {ANCHOR_ANGLE_LABELS[angleOption]}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleConfirmStagedTurnaround()}
                disabled={isBusy}
                className="px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Confirm &amp; Lock 4 Anchors</span>
              </button>
              <button
                type="button"
                onClick={() => setStagedSheet(null)}
                disabled={isBusy}
                className="px-3 py-2 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* 4 Torso-Up Studio Anchor Slots */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {ANCHOR_ANGLES.map((angle) => {
            const url = (anchors[angle] || '').trim();
            return (
              <div
                key={angle}
                className="rounded-xl border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#0E0E11] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-[#111318] dark:text-[#F2F2F5]">
                    {ANCHOR_ANGLE_LABELS[angle]}
                  </span>
                  {url ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      Missing
                    </span>
                  )}
                </div>

                <div className="aspect-square w-full rounded-lg overflow-hidden border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#16161B] flex items-center justify-center">
                  {url ? (
                    <img
                      src={url}
                      alt={`${soul.name} ${ANCHOR_ANGLE_LABELS[angle]} visual anchor`}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="text-center px-2 space-y-1">
                      <Upload className="w-4 h-4 mx-auto text-[#5F677A] dark:text-[#686878]" />
                      <div className="text-[10px] text-[#5F677A] dark:text-[#8E8E9E]">
                        Torso-up {ANCHOR_ANGLE_LABELS[angle].toLowerCase()}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => angleFileRefs.current[angle]?.click()}
                    disabled={isBusy}
                    className="flex-1 px-2 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    {url ? 'Replace' : 'Upload'}
                  </button>
                  {url && (
                    <button
                      type="button"
                      onClick={() => handleRemoveSingleAnchor(angle)}
                      disabled={isBusy}
                      aria-label={`Clear ${ANCHOR_ANGLE_LABELS[angle]} anchor`}
                      className="p-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] text-[#5F677A] hover:text-rose-600 dark:border-[#272730] dark:bg-[#16161B] dark:text-[#9898A6] dark:hover:text-red-400 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <input
                    ref={(el) => {
                      angleFileRefs.current[angle] = el;
                    }}
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    onChange={(e) => void handleUploadSingleAnchor(angle, e)}
                    className="hidden"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Canonical Visual Anchor Spec */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`anchor-spec-${soul.id}`}
              className="text-[11px] font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]"
            >
              Locked Physical Identity Spec (Auto-Injected Into Scene Prompts)
            </label>
          </div>
          <textarea
            id={`anchor-spec-${soul.id}`}
            rows={3}
            value={soul.avatarConfig?.visualAnchorSpec || ''}
            onChange={(e) => {
              const nextSpec = e.target.value;
              onUpdateSoulPatch(soul.id, {
                avatarConfig: {
                  ...soul.avatarConfig,
                  visualAnchorSpec: nextSpec,
                  visualSeed: effectiveSeed,
                  anchorLocked: Boolean(nextSpec.trim()) && allFourPresent,
                },
              });
            }}
            placeholder="Generated automatically by Gemini Vision from your 4 anchor views (or editable manually): face shape, skin undertone, eyes, brows, nose, lips, hair color/length/parting, build, and markings..."
            className="w-full rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#0E0E11] p-3 text-xs leading-relaxed dark:text-[#F2F2F5] dark:placeholder:text-[#686878] focus:outline-none focus:border-[#D94A56]"
          />
        </div>
      </div>
    </div>
  );
};

