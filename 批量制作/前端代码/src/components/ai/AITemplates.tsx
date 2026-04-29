import React from 'react';
import { 
  Plus, 
  Search, 
  RefreshCw, 
  Edit3, 
  Trash2, 
  LayoutGrid, 
  ChevronLeft, 
  ChevronRight,
  X,
  Minus,
  Check
} from 'lucide-react';
import { MOCK_AI_TEMPLATES } from '../../services/mockData';
import { AIPromptTemplate } from '../../types';
import { motion, AnimatePresence } from 'motion/react';
import { parseListTimeMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';
import { api } from '../../services/api';

export default function AITemplates() {
  const [templates, setTemplates] = React.useState<AIPromptTemplate[]>([]);
  const [activeTab, setActiveTab] = React.useState<'Rewrite' | 'Summary'>('Rewrite');
  const [searchTerm, setSearchTerm] = React.useState('');
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [isModalOpen, setIsModalOpen] = React.useState(false);
  const [editingTemplate, setEditingTemplate] = React.useState<AIPromptTemplate | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadTemplates = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await api.getAiTemplates();
      setTemplates(data);
      setError(null);
    } catch (err) {
      setTemplates(MOCK_AI_TEMPLATES);
      setError(err instanceof Error ? err.message : '模板读取失败');
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const filteredTemplates = React.useMemo(() => {
    const list = templates.filter(
      (t) =>
        t.type === activeTab &&
        (t.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
          t.id.toLowerCase().includes(searchTerm.toLowerCase())),
    );
    return sortByLatestTimeDesc(list, (t: AIPromptTemplate) => parseListTimeMs(t.createdAt));
  }, [templates, activeTab, searchTerm]);

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredTemplates.length && filteredTemplates.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredTemplates.map(t => t.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const openEditModal = (template?: AIPromptTemplate) => {
    if (template) {
      setEditingTemplate(template);
    } else {
      setEditingTemplate({
        id: `TPL${Date.now()}`,
        name: '',
        type: activeTab,
        prompt: '',
        weight: 0,
        isActive: true,
        createdAt: new Date().toISOString().replace('T', ' ').split('.')[0]
      });
    }
    setIsModalOpen(true);
  };

  const handleDelete = async () => {
    if (selectedIds.size === 0) return;
    try {
      await api.deleteAiTemplates(Array.from(selectedIds));
      setSelectedIds(new Set());
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : '模板删除失败');
    }
  };

  const handleSave = async () => {
    if (!editingTemplate) return;
    if (!editingTemplate.name.trim() || !editingTemplate.prompt.trim()) {
      setError('请先填写模板名称和提示词。');
      return;
    }

    try {
      if (templates.some((template) => template.id === editingTemplate.id)) {
        await api.updateAiTemplate(editingTemplate.id, editingTemplate);
      } else {
        await api.createAiTemplate(editingTemplate);
      }
      setIsModalOpen(false);
      setEditingTemplate(null);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : '模板保存失败');
    }
  };

  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-300">
      {/* Tabs */}
      <div className="flex border-b border-slate-200">
        <button 
          onClick={() => setActiveTab('Rewrite')}
          className={`px-6 py-3 text-sm font-bold transition-all relative ${
            activeTab === 'Rewrite' ? 'text-blue-600' : 'text-slate-500 hover:text-slate-700'
          }`}
        >
          改写模板
          {activeTab === 'Rewrite' && (
            <motion.div layoutId="activeTab" className="absolute bottom-[-1px] left-0 right-0 h-0.5 bg-blue-600" />
          )}
        </button>
        <button 
          onClick={() => setActiveTab('Summary')}
          className={`px-6 py-3 text-sm font-bold transition-all relative ${
            activeTab === 'Summary' ? 'text-blue-600' : 'text-slate-500 hover:text-slate-700'
          }`}
        >
          总结模板
          {activeTab === 'Summary' && (
            <motion.div layoutId="activeTab" className="absolute bottom-[-1px] left-0 right-0 h-0.5 bg-blue-600" />
          )}
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex items-center justify-between gap-4 py-2">
        <div className="flex items-center gap-2">
          <button
            onClick={() => void loadTemplates()}
            className="p-2 bg-slate-800 text-white rounded hover:bg-slate-700 transition-all"
          >
            <RefreshCw size={16} />
          </button>
          <button 
            onClick={() => openEditModal()}
            className="flex items-center gap-2 px-4 py-2 bg-blue-500 text-white rounded text-xs font-bold hover:bg-blue-600 transition-all shadow-sm"
          >
            <Plus size={16} />
            添加
          </button>
          <button 
            disabled={selectedIds.size !== 1}
            onClick={() => {
              const id = Array.from(selectedIds)[0];
              const t = templates.find(t => t.id === id);
              if (t) openEditModal(t);
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded text-xs font-bold transition-all border ${
              selectedIds.size === 1 ? 'bg-blue-500 text-white border-blue-600 hover:bg-blue-600' : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
            }`}
          >
            <Edit3 size={16} />
            编辑
          </button>
          <button 
            disabled={selectedIds.size === 0}
            onClick={() => void handleDelete()}
            className={`flex items-center gap-2 px-4 py-2 rounded text-xs font-bold transition-all border ${
              selectedIds.size > 0 ? 'bg-rose-100 text-rose-500 border-rose-200 hover:bg-rose-200' : 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
            }`}
          >
            <Trash2 size={16} />
            删除
          </button>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
            <input 
              type="text" 
              placeholder="请输入模板ID或名称搜..."
              className="pl-9 pr-4 py-2 bg-white border border-slate-200 rounded text-xs w-64 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <button className="p-2 border border-slate-200 rounded text-slate-400 hover:bg-slate-50 transition-all">
            <LayoutGrid size={16} />
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded border border-slate-200 shadow-sm overflow-hidden">
        {error && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-700">
            AI 模板接口异常：{error}
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                <th className="p-4 w-10">
                  <input 
                    type="checkbox" 
                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    checked={filteredTemplates.length > 0 && selectedIds.size === filteredTemplates.length}
                    onChange={toggleSelectAll}
                  />
                </th>
                <th className="p-4 text-xs font-bold text-slate-700">模板名称</th>
                <th className="p-4 text-xs font-bold text-slate-700">模板分类</th>
                <th className="p-4 text-xs font-bold text-slate-700">提示词</th>
                <th className="p-4 text-xs font-bold text-slate-700">状态</th>
                <th className="p-4 text-xs font-bold text-slate-700 text-center flex items-center justify-center gap-1">
                  权重 <div className="flex flex-col"><ChevronRight size={10} className="-rotate-90" /><ChevronRight size={10} className="rotate-90" /></div>
                </th>
                <th className="p-4 text-xs font-bold text-slate-700 text-center">备注</th>
                <th className="p-4 text-xs font-bold text-slate-700 text-center flex items-center justify-center gap-1">
                  创建时间 <div className="flex flex-col"><ChevronRight size={10} className="-rotate-90" /><ChevronRight size={10} className="rotate-90" /></div>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTemplates.map((tpl) => (
                <tr 
                  key={tpl.id} 
                  className={`hover:bg-slate-50 transition-colors group cursor-pointer ${selectedIds.has(tpl.id) ? 'bg-blue-50/50' : ''}`}
                  onClick={() => toggleSelectOne(tpl.id)}
                >
                  <td className="p-4" onClick={(e) => e.stopPropagation()}>
                    <input 
                      type="checkbox" 
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      checked={selectedIds.has(tpl.id)}
                      onChange={() => toggleSelectOne(tpl.id)}
                    />
                  </td>
                  <td className="p-4 whitespace-nowrap text-xs text-slate-700">{tpl.name}</td>
                  <td className="p-4 whitespace-nowrap text-xs text-slate-400 font-mono italic">
                    {tpl.type.toLowerCase()}
                  </td>
                  <td className="p-4 max-w-[300px]">
                    <div className="text-xs text-slate-500 truncate" title={tpl.prompt}>{tpl.prompt}</div>
                  </td>
                  <td className="p-4">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      tpl.isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'
                    }`}>
                      {tpl.isActive ? '启用' : '停用'}
                    </span>
                  </td>
                  <td className="p-4 text-center text-xs text-slate-700 font-mono">{tpl.weight}</td>
                  <td className="p-4 text-xs text-slate-500 text-center italic">{tpl.remark || '-'}</td>
                  <td className="p-4 text-center text-xs text-slate-500 font-mono">{tpl.createdAt}</td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-400">
                    正在读取模板数据...
                  </td>
                </tr>
              )}
              {!isLoading && filteredTemplates.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-400">
                    当前没有匹配的模板
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="p-4 border-t border-slate-200 bg-white flex items-center justify-between">
          <div className="flex items-center gap-6">
            <div className="relative">
              <select className="appearance-none pl-3 pr-8 py-1 bg-white border border-slate-200 rounded text-xs outline-none cursor-pointer">
                <option>10条/页</option>
                <option>20条/页</option>
                <option>50条/页</option>
              </select>
              <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                <ChevronDown size={12} />
              </div>
            </div>
            <span className="text-xs text-slate-500">共 {filteredTemplates.length} 条</span>
          </div>
          <div className="flex items-center gap-2">
            <button className="p-1 px-2 border border-slate-200 rounded text-slate-300 disabled:opacity-50" disabled><ChevronLeft size={16} /></button>
            <button className="w-7 h-7 bg-blue-600 text-white rounded text-xs font-bold">1</button>
            <button className="p-1 px-2 border border-slate-200 rounded text-slate-300 disabled:opacity-50" disabled><ChevronRight size={16} /></button>
            <div className="flex items-center gap-2 ml-4">
              <span className="text-xs text-slate-500">前往</span>
              <input type="text" defaultValue="1" className="w-8 h-7 text-center border border-slate-200 rounded text-xs focus:ring-1 focus:ring-blue-500 outline-none" />
              <span className="text-xs text-slate-500">页</span>
            </div>
          </div>
        </div>
      </div>

      {/* Edit Modal */}
      <AnimatePresence>
        {isModalOpen && editingTemplate && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsModalOpen(false)}
              className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative bg-white w-full max-w-lg rounded-xl shadow-2xl overflow-hidden"
            >
              <div className="flex items-center justify-between p-4 border-b border-slate-200">
                <h3 className="text-sm font-bold text-slate-700">编辑</h3>
                <button 
                  onClick={() => setIsModalOpen(false)}
                  className="p-1 text-slate-400 hover:text-slate-600 transition-all"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-6 space-y-6">
                {/* Name */}
                <div className="grid grid-cols-4 items-center gap-4">
                  <label className="text-right text-xs font-bold text-slate-500 flex items-center justify-end gap-1">
                    <span className="text-rose-500">*</span> 模板名称
                  </label>
                  <div className="col-span-3 relative">
                    <input 
                      type="text" 
                      value={editingTemplate.name}
                      onChange={(e) => setEditingTemplate({...editingTemplate, name: e.target.value})}
                      className="w-full px-3 py-1.5 border border-slate-200 rounded text-xs focus:ring-1 focus:ring-blue-500 outline-none pr-16" 
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-mono font-bold">
                      {editingTemplate.name.length} / 100
                    </span>
                  </div>
                </div>

                {/* Category */}
                <div className="grid grid-cols-4 items-center gap-4">
                  <label className="text-right text-xs font-bold text-slate-500 flex items-center justify-end gap-1 font-bold">
                    <span className="text-rose-500 font-bold">*</span> 模板分类
                  </label>
                  <div className="col-span-3 flex items-center gap-6">
                    <label className="flex items-center gap-2 cursor-pointer group">
                      <div className="relative flex items-center justify-center">
                        <input 
                          type="radio" 
                          name="tpl_cat" 
                          checked={editingTemplate.type === 'Rewrite'}
                          onChange={() => setEditingTemplate({...editingTemplate, type: 'Rewrite'})}
                          className="w-4 h-4 accent-blue-600 border-slate-300" 
                        />
                      </div>
                      <span className="text-xs text-slate-600 font-bold">改写模板</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer group">
                      <input 
                        type="radio" 
                        name="tpl_cat" 
                        checked={editingTemplate.type === 'Summary'}
                        onChange={() => setEditingTemplate({...editingTemplate, type: 'Summary'})}
                        className="w-4 h-4 accent-blue-600 border-slate-300"
                      />
                      <span className="text-xs text-slate-600 font-bold">总结模板</span>
                    </label>
                  </div>
                </div>

                {/* Prompt */}
                <div className="grid grid-cols-4 gap-4">
                  <label className="text-right text-xs font-bold text-slate-500 mt-2 flex items-center justify-end gap-1">
                    <span className="text-rose-500">*</span> 提示词
                  </label>
                  <div className="col-span-3">
                    <textarea 
                      value={editingTemplate.prompt}
                      onChange={(e) => setEditingTemplate({...editingTemplate, prompt: e.target.value})}
                      className="w-full h-32 p-3 border border-slate-200 rounded text-xs focus:ring-1 focus:ring-blue-500 outline-none resize-none font-mono leading-relaxed" 
                    />
                  </div>
                </div>

                {/* Status */}
                <div className="grid grid-cols-4 items-center gap-4">
                  <label className="text-right text-xs font-bold text-slate-500 flex items-center justify-end gap-1">
                    <span className="text-rose-500">*</span> 状态
                  </label>
                  <div className="col-span-3 flex items-center gap-6">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input 
                        type="radio" 
                        name="tpl_status" 
                        checked={editingTemplate.isActive}
                        onChange={() => setEditingTemplate({...editingTemplate, isActive: true})}
                        className="w-4 h-4 accent-blue-600 border-slate-300" 
                      />
                      <span className="text-xs text-slate-600 font-bold">启用</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input 
                        type="radio" 
                        name="tpl_status" 
                        checked={!editingTemplate.isActive}
                        onChange={() => setEditingTemplate({...editingTemplate, isActive: false})}
                        className="w-4 h-4 accent-blue-600 border-slate-300"
                      />
                      <span className="text-xs text-slate-600 font-bold">停用</span>
                    </label>
                  </div>
                </div>

                {/* Weight */}
                <div className="grid grid-cols-4 items-center gap-4">
                  <label className="text-right text-xs font-bold text-slate-500">权重</label>
                  <div className="col-span-3 flex items-center">
                    <div className="flex items-center border border-slate-200 rounded overflow-hidden shadow-sm">
                      <button 
                        onClick={() => setEditingTemplate({...editingTemplate, weight: Math.max(0, editingTemplate.weight - 1)})}
                        className="p-1 px-3 bg-slate-50 text-slate-500 hover:bg-slate-100 border-r border-slate-200"
                      >
                        <Minus size={14} />
                      </button>
                      <input 
                        type="text" 
                        value={editingTemplate.weight}
                        onChange={(e) => {
                          const v = parseInt(e.target.value);
                          if (!isNaN(v)) setEditingTemplate({...editingTemplate, weight: v});
                        }}
                        className="w-12 text-center text-xs font-bold outline-none py-1.5" 
                      />
                      <button 
                        onClick={() => setEditingTemplate({...editingTemplate, weight: editingTemplate.weight + 1})}
                        className="p-1 px-3 bg-slate-50 text-slate-500 hover:bg-slate-100 border-l border-slate-200"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Remark */}
                <div className="grid grid-cols-4 items-center gap-4">
                  <label className="text-right text-xs font-bold text-slate-500">备注</label>
                  <div className="col-span-3">
                    <input 
                      type="text" 
                      placeholder="可选"
                      value={editingTemplate.remark || ''}
                      onChange={(e) => setEditingTemplate({...editingTemplate, remark: e.target.value})}
                      className="w-full px-3 py-1.5 border border-slate-200 rounded text-xs focus:ring-1 focus:ring-blue-500 outline-none" 
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 p-4 bg-slate-50 border-t border-slate-200">
                <button 
                  onClick={() => setIsModalOpen(false)}
                  className="px-6 py-1.5 rounded text-xs font-bold text-slate-600 border border-slate-300 bg-white hover:bg-slate-50"
                >
                  取消
                </button>
                <button 
                  onClick={() => void handleSave()}
                  className="px-6 py-1.5 rounded text-xs font-bold text-white bg-blue-500 hover:bg-blue-600"
                >
                  保存
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ChevronDown({ size, className }: { size: number, className?: string }) {
  return (
    <svg 
      width={size} 
      height={size} 
      viewBox="0 0 24 24" 
      fill="none" 
      stroke="currentColor" 
      strokeWidth="2" 
      strokeLinecap="round" 
      strokeLinejoin="round" 
      className={className}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
