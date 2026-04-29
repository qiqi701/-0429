import React from 'react';
import {
  Library,
  Upload,
  Plus,
  Search,
  RotateCcw,
  Play,
  Pause,
  X,
  Edit3,
  Trash2,
  Settings,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Material } from '../../types';
import { api } from '../../services/api';
import { materialRecencyMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';
import { getMaterialCategoryLabel, getMaterialDisplayName } from '../../utils/materialDisplayName';
import { ListPaginationFooter, LIST_PAGE_SIZE } from '../shared/ListPaginationFooter';
import { END_FRAME_LIBRARY_LABEL, TOP_LAYER_LIBRARY_LABEL } from '../../../shared/materialLibrary';

/** 背景图 / BGM 默认全局题材（与 API `DEFAULT_STORY_MATERIAL_CATEGORIES` 一致）；实际列表由 GET/PUT `/api/story-material-categories` 同步 */
export const STORY_MATERIAL_CATEGORIES_FALLBACK = [
  '现代言情',
  '古代言情',
  '都市现代',
  '家庭斗争',
  '穿越系统',
] as const;

/** @deprecated 使用接口返回的动态列表；占位名保留便于搜索 */
export const STORY_MATERIAL_CATEGORIES = [...STORY_MATERIAL_CATEGORIES_FALLBACK];

export type StoryMaterialCategory = string;

type MaterialEditState = {
  id: string;
  type: Material['type'];
  name: string;
  category: string;
  originalName: string;
};

function formatBgmTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const s = Math.floor(sec % 60);
  const m = Math.floor((sec / 60) % 60);
  const h = Math.floor(sec / 3600);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function MaterialHub({
  initialType,
  viewKey,
}: {
  initialType?: Material['type'];
  viewKey?: string;
}) {
  const [activeTab, setActiveTab] = React.useState<Material['type']>(initialType || 'Background');
  const [selectedMaterial, setSelectedMaterial] = React.useState<Material | null>(null);
  /** 顶层图大图预览 */
  const [topLayerLightbox, setTopLayerLightbox] = React.useState<{ url: string; name: string } | null>(null);
  /** 尾帧视频大图预览 */
  const [endFrameLightbox, setEndFrameLightbox] = React.useState<{ url: string; name: string } | null>(null);
  const [isAddMenuOpen, setIsAddMenuOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [selectedCategory, setSelectedCategory] = React.useState('全部');
  const [materials, setMaterials] = React.useState<Material[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [editingMaterial, setEditingMaterial] = React.useState<MaterialEditState | null>(null);
  const [replacementFile, setReplacementFile] = React.useState<File | null>(null);
  const [isSavingEdit, setIsSavingEdit] = React.useState(false);
  const [deletingMaterialId, setDeletingMaterialId] = React.useState<string | null>(null);
  /** 背景 / BGM 上传时选中的标准分类 */
  const [uploadStoryCategory, setUploadStoryCategory] = React.useState<string>(STORY_MATERIAL_CATEGORIES_FALLBACK[0]);
  const [isUploading, setIsUploading] = React.useState(false);
  const [materialListPage, setMaterialListPage] = React.useState(1);
  const [bulkSelectedIds, setBulkSelectedIds] = React.useState<Set<string>>(() => new Set());
  const [bulkTargetCategory, setBulkTargetCategory] = React.useState('');
  const [bulkCategoryBusy, setBulkCategoryBusy] = React.useState(false);
  /** 背景/BMG 全局题材（与后端 `.local-state/story-material-categories.json` 同步） */
  const [storyCategories, setStoryCategories] = React.useState<string[]>(() => [...STORY_MATERIAL_CATEGORIES_FALLBACK]);
  const [storyCategoryEditorOpen, setStoryCategoryEditorOpen] = React.useState(false);
  const [storyCategoryDraft, setStoryCategoryDraft] = React.useState<string[]>([]);
  const [storyCategorySaving, setStoryCategorySaving] = React.useState(false);
  const singleFileInputRef = React.useRef<HTMLInputElement>(null);
  const batchFileInputRef = React.useRef<HTMLInputElement>(null);
  const replaceFileInputRef = React.useRef<HTMLInputElement>(null);

  const bgmAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const [bgmCurrentId, setBgmCurrentId] = React.useState<string | null>(null);
  const [bgmIsPlaying, setBgmIsPlaying] = React.useState(false);
  const [bgmCurrentTime, setBgmCurrentTime] = React.useState(0);
  const [bgmDuration, setBgmDuration] = React.useState(0);
  /** 每条 BGM 已测到的总时长（秒），用于非当前行显示总时长 */
  const [bgmDurationsById, setBgmDurationsById] = React.useState<Record<string, number>>({});
  const bgmScrubRef = React.useRef(false);
  const bgmScrubTargetIdRef = React.useRef<string | null>(null);
  const bgmTimeThrottleRef = React.useRef(0);

  React.useEffect(() => {
    const el = bgmAudioRef.current;
    if (!el) return;

    const onTime = () => {
      if (bgmScrubRef.current) return;
      const now = performance.now();
      if (now - bgmTimeThrottleRef.current < 100) return;
      bgmTimeThrottleRef.current = now;
      setBgmCurrentTime(el.currentTime);
    };

    const onMeta = () => {
      const id = bgmCurrentId;
      if (id && Number.isFinite(el.duration) && el.duration > 0) {
        setBgmDurationsById((prev) => ({ ...prev, [id]: el.duration }));
        setBgmDuration(el.duration);
      }
    };

    el.addEventListener('timeupdate', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);

    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
    };
  }, [bgmCurrentId]);

  /** 鼠标/触摸在条外松手也能结束 scrub */
  React.useEffect(() => {
    const up = () => {
      if (!bgmScrubRef.current) return;
      bgmScrubRef.current = false;
      bgmScrubTargetIdRef.current = null;
      const el = bgmAudioRef.current;
      if (el) setBgmCurrentTime(el.currentTime);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  const toggleBgmPreview = React.useCallback((m: Material) => {
    if (m.type !== 'BGM' || !m.url) return;
    const el = bgmAudioRef.current;
    if (!el) return;
    if (bgmCurrentId === m.id) {
      if (el.paused) {
        void el.play();
      } else {
        el.pause();
      }
      return;
    }
    el.src = m.url;
    setBgmCurrentId(m.id);
    setBgmCurrentTime(0);
    setBgmDuration(0);
    void el.play().catch(() => {
      setBgmCurrentId(null);
      setBgmIsPlaying(false);
    });
  }, [bgmCurrentId]);

  const handleBgmScrubPointerDown = React.useCallback(
    (material: Material) => {
      if (material.type !== 'BGM' || !material.url) return;
      bgmScrubTargetIdRef.current = material.id;
      if (material.id !== bgmCurrentId) {
        const el = bgmAudioRef.current;
        if (!el) return;
        el.src = material.url;
        setBgmCurrentId(material.id);
        setBgmCurrentTime(0);
        setBgmDuration(0);
        void el.play().catch(() => {
          setBgmCurrentId(null);
          setBgmIsPlaying(false);
          bgmScrubTargetIdRef.current = null;
        });
      }
      bgmScrubRef.current = true;
    },
    [bgmCurrentId],
  );

  const handleBgmScrubInput = React.useCallback(
    (material: Material, e: React.FormEvent<HTMLInputElement>) => {
      const v = e.currentTarget.valueAsNumber;
      if (!Number.isFinite(v)) return;
      const isTarget = material.id === bgmCurrentId || material.id === bgmScrubTargetIdRef.current;
      if (!isTarget) return;
      const el = bgmAudioRef.current;
      if (!el) return;
      const cap = el.duration > 0 ? el.duration : Math.max(v, 0.01);
      const t = Math.max(0, Math.min(v, cap));
      el.currentTime = t;
      setBgmCurrentTime(t);
    },
    [bgmCurrentId],
  );

  const getBgmRowDuration = (material: Material) => {
    if (bgmCurrentId === material.id) {
      const el = bgmAudioRef.current;
      if (el && Number.isFinite(el.duration) && el.duration > 0) return el.duration;
      if (bgmDuration > 0) return bgmDuration;
    }
    const known = bgmDurationsById[material.id];
    return known && known > 0 ? known : 0;
  };

  const getBgmRowCurrent = (material: Material) => {
    if (bgmCurrentId !== material.id) return 0;
    return bgmCurrentTime;
  };

  const getBgmRangeMax = (material: Material) => {
    const d = getBgmRowDuration(material);
    if (bgmCurrentId === material.id) {
      const el = bgmAudioRef.current;
      const m = el && el.duration > 0 ? el.duration : d;
      return Math.max(m, 0.01, bgmCurrentTime, 0.01);
    }
    return Math.max(d, 0.01);
  };

  const bgmMetaRequestedRef = React.useRef<Set<string>>(new Set());

  /** 预取每条 BGM 的时长（仅一次/条），便于未播放时显示总时间 */
  React.useEffect(() => {
    if (activeTab !== 'BGM') return;
    const bgs = materials.filter((m) => m.type === 'BGM' && m.url);
    bgs.forEach((m) => {
      if (bgmMetaRequestedRef.current.has(m.id)) return;
      bgmMetaRequestedRef.current.add(m.id);
      const a = new Audio();
      a.preload = 'metadata';
      a.src = m.url;
      const onMeta = () => {
        if (Number.isFinite(a.duration) && a.duration > 0) {
          setBgmDurationsById((prev) => (prev[m.id] != null ? prev : { ...prev, [m.id]: a.duration }));
        }
      };
      a.addEventListener('loadedmetadata', onMeta, { once: true });
      a.addEventListener('error', onMeta, { once: true });
    });
  }, [activeTab, materials]);

  React.useEffect(() => {
    if (activeTab !== 'BGM') {
      bgmAudioRef.current?.pause();
      setBgmCurrentId(null);
      setBgmIsPlaying(false);
      setBgmCurrentTime(0);
      setBgmDuration(0);
    }
  }, [activeTab]);

  React.useEffect(
    () => () => {
      bgmAudioRef.current?.pause();
    },
    [],
  );

  React.useEffect(() => {
    setActiveTab(initialType || 'Background');
    setSelectedMaterial(null);
    setTopLayerLightbox(null);
    setEndFrameLightbox(null);
    setIsAddMenuOpen(false);
    setSearchQuery('');
    setSelectedCategory('全部');
    setEditingMaterial(null);
    setReplacementFile(null);
    setMaterialListPage(1);
    setBulkSelectedIds(new Set());
  }, [initialType, viewKey]);

  React.useEffect(() => {
    if (!topLayerLightbox && !endFrameLightbox && !editingMaterial && !storyCategoryEditorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTopLayerLightbox(null);
        setEndFrameLightbox(null);
        setEditingMaterial(null);
        setReplacementFile(null);
        setStoryCategoryEditorOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [topLayerLightbox, endFrameLightbox, editingMaterial, storyCategoryEditorOpen]);

  React.useEffect(() => {
    setBulkSelectedIds(new Set());
  }, [activeTab, searchQuery, selectedCategory]);

  React.useEffect(() => {
    setSelectedCategory('全部');
  }, [activeTab]);

  React.useEffect(() => {
    if (activeTab === 'Background' || activeTab === 'BGM') {
      setBulkTargetCategory((prev) =>
        prev && storyCategories.includes(prev) ? prev : storyCategories[0] || '',
      );
    } else {
      setBulkTargetCategory('');
    }
  }, [activeTab, storyCategories]);

  const usesStoryCategories = activeTab === 'Background' || activeTab === 'BGM';
  const showCategoryChips = usesStoryCategories;
  const showCategoryColumn = usesStoryCategories;
  const fixedLibraryCategory =
    activeTab === 'TopLayer' ? TOP_LAYER_LIBRARY_LABEL : activeTab === 'EndFrame' ? END_FRAME_LIBRARY_LABEL : '';

  const storyFilterOptions = React.useMemo(
    () => ['全部', ...storyCategories] as const,
    [storyCategories],
  );

  React.useEffect(() => {
    if (usesStoryCategories) {
      setSelectedCategory((prev) => (storyFilterOptions as readonly string[]).includes(prev) ? prev : '全部');
    }
  }, [activeTab, usesStoryCategories, storyFilterOptions]);

  const loadStoryCategoriesFromApi = React.useCallback(async () => {
    try {
      const { categories } = await api.getStoryMaterialCategories();
      if (Array.isArray(categories) && categories.length > 0) {
        setStoryCategories(categories);
      }
    } catch {
      /* 离线时保留本地默认 */
    }
  }, []);

  React.useEffect(() => {
    void loadStoryCategoriesFromApi();
  }, [loadStoryCategoriesFromApi]);

  React.useEffect(() => {
    if (!storyCategories.length) return;
    setUploadStoryCategory((prev) => (storyCategories.includes(prev) ? prev : storyCategories[0]));
  }, [storyCategories]);

  const loadMaterials = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await api.getMaterials();
      setMaterials(data);
      setError(null);
    } catch (err) {
      setMaterials([]);
      setError(err instanceof Error ? err.message : '无法连接本地 API');
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadMaterials();
  }, [loadMaterials]);

  React.useEffect(() => {
    setEditingMaterial(null);
    setReplacementFile(null);
  }, [activeTab]);

  const fileInputAccept = React.useMemo(() => {
    if (activeTab === 'Background' || activeTab === 'TopLayer') {
      return 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
    }
    if (activeTab === 'BGM') {
      return 'audio/*,.flac,audio/flac,.mp3,.wav,.m4a,.aac';
    }
    return 'video/*,video/mp4,video/quicktime,video/x-m4v,.mp4,.mov,.m4v';
  }, [activeTab]);

  const uploadPickedFiles = React.useCallback(
    async (fileList: FileList | null, mode: 'single' | 'batch') => {
      if (!fileList?.length) return;
      const arr = Array.from(fileList);
      const toSend = mode === 'single' ? arr.slice(0, 1) : arr;
      setIsUploading(true);
      setError(null);
      try {
        const fd = new FormData();
        fd.append('type', activeTab);
        if (activeTab === 'Background' || activeTab === 'BGM') {
          fd.append('category', uploadStoryCategory);
        }
        for (const f of toSend) {
          fd.append('files', f);
        }
        const res = await api.uploadMaterials(fd);
        if (res.ok) {
          setIsAddMenuOpen(false);
          await loadMaterials();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '上传失败');
      } finally {
        setIsUploading(false);
        if (singleFileInputRef.current) singleFileInputRef.current.value = '';
        if (batchFileInputRef.current) batchFileInputRef.current.value = '';
      }
    },
    [activeTab, loadMaterials, uploadStoryCategory],
  );

  const filteredMaterials = React.useMemo(() => {
    const list = materials.filter((material) => {
      const matchesType = material.type === activeTab;
      const displayName = getMaterialDisplayName(material);
      const categoryLabel = usesStoryCategories ? getMaterialCategoryLabel(material) : '';
      const matchesSearch =
        displayName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        material.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        material.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
        categoryLabel.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesCategory = !usesStoryCategories || selectedCategory === '全部' || categoryLabel === selectedCategory;
      return matchesType && matchesSearch && matchesCategory;
    });
    return sortByLatestTimeDesc(list, materialRecencyMs);
  }, [activeTab, materials, searchQuery, selectedCategory, usesStoryCategories]);

  React.useEffect(() => {
    setMaterialListPage(1);
  }, [activeTab, searchQuery, selectedCategory]);

  const materialListTotalPages = Math.max(1, Math.ceil(filteredMaterials.length / LIST_PAGE_SIZE));
  const materialListSafePage = Math.min(materialListPage, materialListTotalPages);
  const pagedMaterials = filteredMaterials.slice(
    (materialListSafePage - 1) * LIST_PAGE_SIZE,
    materialListSafePage * LIST_PAGE_SIZE,
  );

  React.useEffect(() => {
    if (materialListPage !== materialListSafePage) setMaterialListPage(materialListSafePage);
  }, [materialListPage, materialListSafePage]);

  const bulkSelectedInFilterCount = React.useMemo(
    () => filteredMaterials.reduce((n, m) => (bulkSelectedIds.has(m.id) ? n + 1 : n), 0),
    [filteredMaterials, bulkSelectedIds],
  );

  const isBulkPageAllSelected = React.useMemo(
    () => pagedMaterials.length > 0 && pagedMaterials.every((m) => bulkSelectedIds.has(m.id)),
    [pagedMaterials, bulkSelectedIds],
  );

  const toggleBulkSelectAllPage = React.useCallback(() => {
    const pageIds = pagedMaterials.map((m) => m.id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => bulkSelectedIds.has(id));
    const next = new Set(bulkSelectedIds);
    if (allSelected) {
      pageIds.forEach((id) => next.delete(id));
    } else {
      pageIds.forEach((id) => next.add(id));
    }
    setBulkSelectedIds(next);
  }, [pagedMaterials, bulkSelectedIds]);

  const toggleBulkSelectOne = React.useCallback((id: string) => {
    const next = new Set(bulkSelectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setBulkSelectedIds(next);
  }, [bulkSelectedIds]);

  const handleBulkChangeCategory = React.useCallback(async () => {
    const targets = filteredMaterials.filter((m) => bulkSelectedIds.has(m.id));
    if (targets.length === 0) return;
    setBulkCategoryBusy(true);
    setError(null);
    let failures = 0;
    try {
      for (const m of targets) {
        const display = getMaterialDisplayName(m);
        const fd = new FormData();
        fd.append('name', display);
        fd.append('category', bulkTargetCategory.trim());
        try {
          await api.updateMaterial(m.id, fd);
        } catch {
          failures += 1;
        }
      }
      await loadMaterials();
      setBulkSelectedIds(new Set());
      if (failures > 0) {
        setError(`批量改分类已提交，但有 ${failures} 条失败（如同分类下同名等）。`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量改分类失败');
    } finally {
      setBulkCategoryBusy(false);
    }
  }, [filteredMaterials, bulkSelectedIds, bulkTargetCategory, loadMaterials]);

  const openEditModal = React.useCallback((material: Material) => {
    const display = getMaterialDisplayName(material);
    setEditingMaterial({
      id: material.id,
      type: material.type,
      name: display,
      category:
        (material.type === 'TopLayer' || material.type === 'EndFrame')
          ? ''
          : material.category,
      originalName: display,
    });
    setReplacementFile(null);
  }, []);

  const categoryOptionsForEdit = React.useMemo(() => {
    if (!editingMaterial) return storyCategories.length > 0 ? storyCategories : [...STORY_MATERIAL_CATEGORIES_FALLBACK];
    if (editingMaterial.type !== 'Background' && editingMaterial.type !== 'BGM') return [];
    const base = storyCategories.length > 0 ? storyCategories : [...STORY_MATERIAL_CATEGORIES_FALLBACK];
    const extras =
      editingMaterial.category && !base.includes(editingMaterial.category) ? [editingMaterial.category] : [];
    return [...base, ...extras];
  }, [editingMaterial, storyCategories]);

  const handleDeleteMaterial = React.useCallback(
    async (material: Material) => {
      const ok = window.confirm(`确定删除素材「${getMaterialDisplayName(material)}」吗？此操作不可撤销。`);
      if (!ok) return;
      setDeletingMaterialId(material.id);
      setError(null);
      try {
        await api.deleteMaterial(material.id);
        setBulkSelectedIds((prev) => {
          if (!prev.has(material.id)) return prev;
          const next = new Set(prev);
          next.delete(material.id);
          return next;
        });
        if (bgmCurrentId === material.id) {
          bgmAudioRef.current?.pause();
          setBgmCurrentId(null);
          setBgmIsPlaying(false);
          setBgmCurrentTime(0);
          setBgmDuration(0);
        }
        if (selectedMaterial?.id === material.id) setSelectedMaterial(null);
        if (editingMaterial?.id === material.id) {
          setEditingMaterial(null);
          setReplacementFile(null);
        }
        await loadMaterials();
      } catch (err) {
        setError(err instanceof Error ? err.message : '素材删除失败');
      } finally {
        setDeletingMaterialId(null);
      }
    },
    [bgmCurrentId, editingMaterial?.id, loadMaterials, selectedMaterial?.id],
  );

  const handleSaveMaterialEdit = React.useCallback(async () => {
    if (!editingMaterial) return;
    const trimmedName = editingMaterial.name.trim();
    if (!trimmedName) {
      setError('素材名称不能为空。');
      return;
    }
    setIsSavingEdit(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('name', trimmedName);
      if (editingMaterial.type === 'Background' || editingMaterial.type === 'BGM') {
        formData.append('category', editingMaterial.category.trim());
      }
      if (replacementFile) formData.append('file', replacementFile);
      await api.updateMaterial(editingMaterial.id, formData);
      setEditingMaterial(null);
      setReplacementFile(null);
      await loadMaterials();
    } catch (err) {
      setError(err instanceof Error ? err.message : '素材更新失败');
    } finally {
      setIsSavingEdit(false);
    }
  }, [editingMaterial, loadMaterials, replacementFile]);

  const handleSaveStoryCategories = React.useCallback(async () => {
    const trimmed = storyCategoryDraft.map((s) => s.trim()).filter((s) => s.length > 0);
    const seen = new Set<string>();
    const dedup = trimmed.filter((x) => {
      if (seen.has(x)) return false;
      seen.add(x);
      return true;
    });
    if (dedup.length === 0) {
      setError('至少保留一个全局题材分类名称。');
      return;
    }
    setStoryCategorySaving(true);
    setError(null);
    try {
      const { categories } = await api.putStoryMaterialCategories({ categories: dedup });
      setStoryCategories(categories);
      setStoryCategoryEditorOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存全局题材失败');
    } finally {
      setStoryCategorySaving(false);
    }
  }, [storyCategoryDraft]);

  return (
    <div className="animate-in fade-in duration-300 min-h-[700px]">
      <audio
        ref={bgmAudioRef}
        className="hidden"
        preload="metadata"
        onPlay={() => setBgmIsPlaying(true)}
        onPause={() => setBgmIsPlaying(false)}
        onEnded={() => {
          setBgmIsPlaying(false);
          setBgmCurrentId(null);
          setBgmCurrentTime(0);
          setBgmDuration(0);
        }}
      />
      <div className="flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-3 rounded border border-slate-200 shadow-sm">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadMaterials}
              className="p-1.5 text-slate-600 hover:bg-slate-100 rounded border border-slate-200 transition-all"
            >
              <RotateCcw size={16} />
            </button>
            {usesStoryCategories && (
              <button
                type="button"
                title="编辑全局题材分类（背景图与 BGM 子文件夹共用；保存后上传与校验均以此为准）"
                onClick={() => {
                  setStoryCategoryDraft([...storyCategories]);
                  setStoryCategoryEditorOpen(true);
                }}
                className="flex items-center gap-1.5 p-1.5 sm:px-2.5 text-slate-600 hover:bg-slate-100 rounded border border-slate-200 transition-all text-[11px] font-bold"
              >
                <Settings size={16} />
                <span className="hidden sm:inline">全局题材</span>
              </button>
            )}
            <div className="relative">
              <input
                ref={singleFileInputRef}
                type="file"
                className="hidden"
                accept={fileInputAccept}
                onChange={(e) => {
                  void uploadPickedFiles(e.target.files, 'single');
                }}
              />
              <input
                ref={batchFileInputRef}
                type="file"
                className="hidden"
                accept={fileInputAccept}
                multiple
                onChange={(e) => {
                  void uploadPickedFiles(e.target.files, 'batch');
                }}
              />
              <button
                type="button"
                onClick={() => setIsAddMenuOpen(!isAddMenuOpen)}
                disabled={isUploading}
                className="flex items-center justify-center gap-2 px-4 py-1.5 bg-blue-600 text-white rounded text-xs font-bold hover:bg-blue-700 transition-all shadow-md disabled:opacity-50"
              >
                <Plus size={14} />
                添加素材
              </button>

              <AnimatePresence>
                {isAddMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => !isUploading && setIsAddMenuOpen(false)}
                    />
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 10 }}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute left-0 top-full mt-2 w-64 max-h-[min(80vh,520px)] overflow-y-auto bg-white border border-slate-200 rounded shadow-xl z-50 overflow-x-hidden p-0"
                    >
                      <div className="px-3 py-2 border-b border-slate-100">
                        {activeTab === 'Background' || activeTab === 'BGM' ? (
                          <>
                            <label className="block text-[10px] font-bold text-slate-500 mb-1.5">上传到分类</label>
                            <div className="grid grid-cols-2 gap-1">
                              {storyCategories.map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  disabled={isUploading}
                                  onClick={() => setUploadStoryCategory(c)}
                                  className={`w-full text-left px-2 py-1.5 text-[11px] font-bold rounded border transition-colors ${
                                    uploadStoryCategory === c
                                      ? 'bg-blue-600 text-white border-blue-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  } disabled:opacity-50`}
                                >
                                  {c}
                                </button>
                              ))}
                            </div>
                          </>
                        ) : (
                          <div className="rounded border border-slate-200 bg-slate-50 px-2 py-2 text-[11px] font-bold text-slate-600">
                            上传到：{fixedLibraryCategory || '当前资源库'}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => {
                          if (!isUploading) singleFileInputRef.current?.click();
                        }}
                        className="w-full px-4 py-2.5 text-left text-xs text-slate-600 hover:bg-slate-50 flex items-center gap-2 font-bold disabled:opacity-50"
                      >
                        <Upload size={14} className="text-blue-500" /> 普通上传
                      </button>
                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => {
                          if (!isUploading) batchFileInputRef.current?.click();
                        }}
                        className="w-full px-4 py-2.5 text-left text-xs text-slate-600 hover:bg-slate-50 flex items-center gap-2 font-bold border-t border-slate-100 disabled:opacity-50"
                      >
                        <Library size={14} className="text-blue-500" /> 批量导入
                      </button>
                      {isUploading && (
                        <div className="px-3 py-2 text-[10px] text-slate-500 border-t border-slate-100">正在上传…</div>
                      )}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            {showCategoryChips && (
              <div className="flex max-w-full flex-wrap items-center justify-end gap-1.5">
                {storyFilterOptions.map((label) => {
                  const isActive = selectedCategory === label;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setSelectedCategory(label)}
                      className={`shrink-0 px-2.5 py-1.5 text-[11px] font-bold rounded border transition-all ${
                        isActive
                          ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                          : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="relative w-full md:w-64">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <input
                type="text"
                placeholder={usesStoryCategories ? '搜索分类/名称' : '搜索名称'}
                className="w-full pl-4 pr-10 py-1.5 rounded border border-slate-200 outline-none text-xs"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>
        </div>

        {error && (
          <div className="px-4 py-3 rounded border border-amber-200 bg-amber-50 text-amber-700 text-xs font-bold">
            {error}
          </div>
        )}

        {!error && !isLoading && materials.length === 0 && (
          <div className="px-4 py-6 rounded border border-slate-200 bg-white text-slate-500 text-sm font-medium">
            本地接口已连接，但素材库当前为空。
          </div>
        )}

        <div className="bg-white rounded border border-slate-200 shadow-sm overflow-hidden flex-1 flex flex-col min-h-0">
          {bulkSelectedInFilterCount > 0 && usesStoryCategories && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-200/80 bg-amber-50/95 px-3 py-2.5">
              <span className="text-[11px] font-bold text-amber-900">
                已选 {bulkSelectedInFilterCount} 条<span className="font-medium text-amber-800/90">（当前筛选结果内）</span>
              </span>
              <label className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-700">
                <span className="text-slate-500">改为</span>
                {usesStoryCategories ? (
                  <select
                    value={bulkTargetCategory}
                    onChange={(e) => setBulkTargetCategory(e.target.value)}
                    className="rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-bold outline-none"
                  >
                    {storyCategories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={bulkTargetCategory}
                    onChange={(e) => setBulkTargetCategory(e.target.value)}
                    placeholder="子文件夹名；留空=根目录"
                    className="min-w-[12rem] rounded border border-slate-200 bg-white px-2 py-1.5 font-medium text-slate-700 outline-none"
                  />
                )}
              </label>
              <button
                type="button"
                disabled={bulkCategoryBusy}
                onClick={() => void handleBulkChangeCategory()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-bold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {bulkCategoryBusy ? '更新中…' : '批量修改分类'}
              </button>
              <button
                type="button"
                disabled={bulkCategoryBusy}
                onClick={() => setBulkSelectedIds(new Set())}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                取消所选
              </button>
            </div>
          )}
          <div className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-left border-collapse min-w-[880px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                <th className="w-10 p-3">
                  <input
                    type="checkbox"
                    title="本页全选"
                    aria-label="本页全选"
                    checked={isBulkPageAllSelected}
                    onChange={toggleBulkSelectAllPage}
                  />
                </th>
                <th className="p-3 text-[11px] font-bold text-slate-500 uppercase tracking-wider">名称</th>
                <th className="p-3 text-[11px] font-bold text-slate-500 uppercase tracking-wider">添加人</th>
                {showCategoryColumn && (
                  <th className="p-3 text-[11px] font-bold text-slate-500 uppercase tracking-wider">分类</th>
                )}
                <th className="p-3 text-[11px] font-bold text-slate-500 uppercase tracking-wider">上传时间</th>
                <th className="p-3 text-right text-[11px] font-bold text-slate-500 uppercase tracking-wider w-[9rem]">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedMaterials.map((material) => {
                const display = getMaterialDisplayName(material);
                return (
                <tr
                  key={material.id}
                  className={`hover:bg-slate-50/50 transition-colors group ${bulkSelectedIds.has(material.id) ? 'bg-blue-50/30' : ''}`}
                >
                  <td className="w-10 p-3 align-middle" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={bulkSelectedIds.has(material.id)}
                      onChange={() => toggleBulkSelectOne(material.id)}
                      aria-label={`选择 ${display}`}
                    />
                  </td>
                  <td className="p-3 min-w-0 max-w-xs sm:max-w-sm align-top">
                    {material.type === 'BGM' && !material.thumbnail ? (
                      <div className="w-full space-y-1.5 pr-1">
                        <div className="text-xs font-bold text-slate-800 break-words leading-snug" title={display}>
                          {display}
                        </div>
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleBgmPreview(material);
                            }}
                            title={bgmCurrentId === material.id && bgmIsPlaying ? '暂停' : '播放'}
                            className="h-8 w-8 shrink-0 flex items-center justify-center rounded border border-slate-200 bg-slate-50 text-blue-500 hover:bg-blue-50 hover:border-blue-200 transition-colors"
                          >
                            {bgmCurrentId === material.id && bgmIsPlaying ? (
                              <Pause size={14} className="text-blue-600" />
                            ) : (
                              <Play size={14} className="ml-0.5" />
                            )}
                          </button>
                          <input
                            type="range"
                            min={0}
                            max={getBgmRangeMax(material)}
                            step={0.01}
                            value={getBgmRowCurrent(material)}
                            className="flex-1 min-w-0 h-1.5 accent-blue-600 cursor-pointer align-middle disabled:cursor-not-allowed disabled:opacity-50"
                            aria-label="播放进度"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              handleBgmScrubPointerDown(material);
                            }}
                            onInput={(e) => handleBgmScrubInput(material, e)}
                          />
                          <span className="w-[6.5rem] shrink-0 text-right text-[10px] font-mono text-slate-500 tabular-nums">
                            {formatBgmTime(getBgmRowCurrent(material))} /{' '}
                            {getBgmRowDuration(material) > 0
                              ? formatBgmTime(getBgmRowDuration(material))
                              : '--:--'}
                          </span>
                        </div>
                      </div>
                    ) : material.type === 'EndFrame' ? (
                      <div className="w-full space-y-1.5 pr-1 min-w-0">
                        <div className="text-xs font-bold text-slate-800 break-words leading-snug" title={display}>
                          {display}
                        </div>
                        {/** 列表内小窗 9:16；点击打开弹窗看大图（完整控件） */}
                        <div
                          role="button"
                          tabIndex={0}
                          className="group relative w-full max-w-[min(7.5rem,100%)] cursor-pointer sm:max-w-[8.5rem]"
                          onClick={() => setEndFrameLightbox({ url: material.url, name: display })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setEndFrameLightbox({ url: material.url, name: display });
                            }
                          }}
                        >
                          <div className="relative aspect-[9/16] overflow-hidden rounded border border-slate-200 bg-black">
                            <video
                              src={material.url}
                              className="pointer-events-none h-full w-full object-contain"
                              muted
                              playsInline
                              preload="metadata"
                            />
                            <div className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/30">
                              <span className="rounded-full bg-black/55 p-1.5 text-white opacity-90 shadow-md">
                                <Play size={16} className="ml-0.5" />
                              </span>
                            </div>
                          </div>
                          <p className="mt-0.5 text-center text-[9px] font-bold text-slate-400">点击放大</p>
                        </div>
                      </div>
                    ) : material.type === 'TopLayer' ? (
                      <div className="flex items-start gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setTopLayerLightbox({ url: material.url, name: display })
                          }
                          className="shrink-0 w-14 sm:w-16 aspect-[9/16] overflow-hidden rounded border border-slate-200 bg-slate-100"
                          title="点击预览大图"
                        >
                          <img
                            src={material.thumbnail || material.url}
                            alt=""
                            className="h-full w-full object-contain"
                          />
                        </button>
                        <span className="text-xs font-bold text-slate-700 break-words leading-snug min-w-0 flex-1 pt-0.5">
                          {display}
                        </span>
                      </div>
                    ) : material.type === 'Background' ? (
                      <div className="flex items-start gap-2.5 min-w-0">
                        {material.thumbnail && (
                          <button
                            onClick={() => setSelectedMaterial(material)}
                            className="shrink-0 w-14 sm:w-16 aspect-[9/16] overflow-hidden rounded border border-slate-200 bg-slate-100"
                          >
                            <img
                              src={material.thumbnail || material.url}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        )}
                        <span className="text-xs font-bold text-slate-700 break-words leading-snug min-w-0 flex-1 pt-0.5">
                          {display}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3">
                        {material.thumbnail && (
                          <button
                            onClick={() => setSelectedMaterial(material)}
                            className="w-10 h-10 flex-shrink-0 rounded-sm border border-slate-200 overflow-hidden bg-slate-100"
                          >
                            <img src={material.thumbnail || material.url} className="w-full h-full object-cover" />
                          </button>
                        )}
                        <span className="text-xs font-bold text-slate-700 break-words leading-snug">{display}</span>
                      </div>
                    )}
                  </td>
                  <td className="p-3 text-xs text-slate-600 align-top">{material.addedBy || '-'}</td>
                  {showCategoryColumn && (
                    <td className="p-3 text-xs text-slate-600 align-top">{getMaterialCategoryLabel(material)}</td>
                  )}
                  <td className="p-3 text-xs text-slate-600 align-top">{material.createdAt || '-'}</td>
                  <td className="p-3 align-top">
                    <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEditModal(material)}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-600"
                      >
                        <Edit3 size={12} />
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMaterial(material)}
                        disabled={deletingMaterialId === material.id}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 size={12} />
                        {deletingMaterialId === material.id ? '删除中...' : '删除'}
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
              {isLoading && (
                <tr>
                  <td colSpan={showCategoryColumn ? 6 : 5} className="p-10 text-center text-sm font-medium text-slate-400">
                    正在扫描本地素材...
                  </td>
                </tr>
              )}
              {!isLoading && filteredMaterials.length === 0 && materials.length > 0 && (
                <tr>
                  <td colSpan={showCategoryColumn ? 6 : 5} className="p-10 text-center text-sm font-medium text-slate-400">
                    当前筛选条件下没有匹配素材
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>

          <ListPaginationFooter
            page={materialListPage}
            totalItems={filteredMaterials.length}
            pageSize={LIST_PAGE_SIZE}
            onPageChange={setMaterialListPage}
          />
        </div>

        {selectedMaterial && (
          <div className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">
            已选择素材：{getMaterialDisplayName(selectedMaterial)}
          </div>
        )}

        <AnimatePresence>
          {storyCategoryEditorOpen && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="全局题材分类"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[112] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
              onClick={() => {
                if (storyCategorySaving) return;
                setStoryCategoryEditorOpen(false);
              }}
            >
              <motion.div
                initial={{ scale: 0.97, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.97, opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl"
              >
                <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">全局题材分类</h3>
                    <p className="mt-1 text-[11px] text-slate-500">
                      列表对应「素材库 → 背景图片 / 背景音乐」下子文件夹名称。移除某一项前请先清空两端对应文件夹内文件。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={storyCategorySaving}
                    onClick={() => setStoryCategoryEditorOpen(false)}
                    className="rounded-full p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className="max-h-[min(60vh,440px)] space-y-2 overflow-y-auto px-5 py-4">
                  {storyCategoryDraft.map((row, idx) => (
                    <div key={`cat-${idx}`} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={row}
                        placeholder="题材名称"
                        disabled={storyCategorySaving}
                        onChange={(e) => {
                          const v = e.target.value;
                          setStoryCategoryDraft((prev) =>
                            prev.map((p, i) => (i === idx ? v : p)),
                          );
                        }}
                        className="min-w-0 flex-1 rounded border border-slate-200 px-3 py-2 text-sm outline-none transition-colors focus:border-blue-400"
                      />
                      <button
                        type="button"
                        disabled={storyCategorySaving || storyCategoryDraft.length <= 1}
                        onClick={() =>
                          setStoryCategoryDraft((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="shrink-0 rounded border border-slate-200 p-2 text-slate-500 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40"
                        title="删除此行"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="border-t border-slate-100 px-5 py-3">
                  <button
                    type="button"
                    disabled={storyCategorySaving}
                    onClick={() => setStoryCategoryDraft((prev) => [...prev, ''])}
                    className="text-[11px] font-bold text-blue-600 hover:underline disabled:opacity-50"
                  >
                    + 添加一行
                  </button>
                </div>
                <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-4">
                  <button
                    type="button"
                    disabled={storyCategorySaving}
                    onClick={() => setStoryCategoryEditorOpen(false)}
                    className="rounded border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={storyCategorySaving}
                    onClick={() => void handleSaveStoryCategories()}
                    className="rounded bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {storyCategorySaving ? '保存中…' : '保存'}
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {editingMaterial && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="编辑素材"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
              onClick={() => {
                if (isSavingEdit) return;
                setEditingMaterial(null);
                setReplacementFile(null);
              }}
            >
              <motion.div
                initial={{ scale: 0.97, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.97, opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-2xl"
              >
                <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">编辑素材</h3>
                    <p className="mt-1 text-[11px] text-slate-500">支持改名称、改分类、替换本地文件。</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (isSavingEdit) return;
                      setEditingMaterial(null);
                      setReplacementFile(null);
                    }}
                    className="rounded-full p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="space-y-4 px-5 py-4">
                  <div>
                    <label className="mb-1.5 block text-[11px] font-bold text-slate-500">素材名称</label>
                    <input
                      type="text"
                      value={editingMaterial.name}
                      onChange={(e) => setEditingMaterial({ ...editingMaterial, name: e.target.value })}
                      className="w-full rounded border border-slate-200 px-3 py-2 text-sm outline-none transition-colors focus:border-blue-400"
                      disabled={isSavingEdit}
                    />
                  </div>

                  {(editingMaterial.type === 'Background' || editingMaterial.type === 'BGM') ? (
                    <div>
                      <label className="mb-1.5 block text-[11px] font-bold text-slate-500">素材分类</label>
                      <select
                        value={editingMaterial.category}
                        onChange={(e) => setEditingMaterial({ ...editingMaterial, category: e.target.value })}
                        className="w-full rounded border border-slate-200 px-3 py-2 text-sm outline-none transition-colors focus:border-blue-400"
                        disabled={isSavingEdit}
                      >
                        {categoryOptionsForEdit.map((category) => (
                          <option key={category} value={category}>
                            {category}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1.5 block text-[11px] font-bold text-slate-500">所属资源库</label>
                      <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold text-slate-700">
                        {editingMaterial.type === 'TopLayer'
                          ? '顶层图库'
                          : editingMaterial.type === 'EndFrame'
                            ? '尾帧视频库'
                            : '当前资源库'}
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-bold text-slate-600">替换本地文件</p>
                        <p className="mt-1 text-[11px] text-slate-500">
                          不选则只改名称/分类；选择新文件后会替换当前素材内容。
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => replaceFileInputRef.current?.click()}
                        disabled={isSavingEdit}
                        className="shrink-0 rounded border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                      >
                        选择文件
                      </button>
                    </div>
                    <input
                      ref={replaceFileInputRef}
                      type="file"
                      className="hidden"
                      accept={fileInputAccept}
                      onChange={(e) => setReplacementFile(e.target.files?.[0] ?? null)}
                    />
                    <div className="mt-3 flex items-center justify-between gap-3 rounded border border-dashed border-slate-200 bg-white px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-slate-700">
                          {replacementFile ? replacementFile.name : '当前未选择替换文件'}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {replacementFile
                            ? `${(replacementFile.size / 1024 / 1024).toFixed(2)} MB`
                            : `当前素材：${editingMaterial.originalName}`}
                        </p>
                      </div>
                      {replacementFile && (
                        <button
                          type="button"
                          onClick={() => setReplacementFile(null)}
                          className="shrink-0 rounded border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-500 hover:bg-slate-50"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-4">
                  <button
                    type="button"
                    onClick={() => {
                      if (isSavingEdit) return;
                      setEditingMaterial(null);
                      setReplacementFile(null);
                    }}
                    className="rounded border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
                    disabled={isSavingEdit}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveMaterialEdit()}
                    disabled={isSavingEdit}
                    className="rounded bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isSavingEdit ? '保存中...' : '保存修改'}
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {topLayerLightbox && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="顶层图预览"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
              onClick={() => setTopLayerLightbox(null)}
            >
              <button
                type="button"
                onClick={() => setTopLayerLightbox(null)}
                className="absolute right-3 top-3 rounded-full p-1.5 text-white/90 hover:bg-white/10 hover:text-white"
                title="关闭 (Esc)"
              >
                <X size={22} />
              </button>
              <motion.div
                initial={{ scale: 0.96, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.96, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="flex max-h-[min(90vh,920px)] max-w-full flex-col items-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <img
                  src={topLayerLightbox.url}
                  alt={topLayerLightbox.name}
                  className="max-h-[min(85vh,880px)] w-auto max-w-full rounded-lg object-contain shadow-2xl"
                />
                <p className="max-w-2xl text-center text-sm font-bold text-white/95">{topLayerLightbox.name}</p>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {endFrameLightbox && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="尾帧视频预览"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
              onClick={() => setEndFrameLightbox(null)}
            >
              <button
                type="button"
                onClick={() => setEndFrameLightbox(null)}
                className="absolute right-3 top-3 rounded-full p-1.5 text-white/90 hover:bg-white/10 hover:text-white"
                title="关闭 (Esc)"
              >
                <X size={22} />
              </button>
              <motion.div
                initial={{ scale: 0.96, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.96, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="flex w-full max-w-[min(90vw,32rem)] flex-col items-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="w-full max-h-[min(85vh,900px)] overflow-hidden rounded-lg shadow-2xl">
                  <video
                    key={endFrameLightbox.url}
                    src={endFrameLightbox.url}
                    className="max-h-[min(85vh,900px)] w-full object-contain"
                    controls
                    autoPlay
                    playsInline
                  />
                </div>
                <p className="max-w-2xl text-center text-sm font-bold text-white/95">{endFrameLightbox.name}</p>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
