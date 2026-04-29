import React from 'react';
import {
  LayoutDashboard, 
  BookOpen, 
  Video, 
  ListTodo, 
  Library, 
  Cpu, 
  Settings,
  Menu,
  ChevronDown,
  ExternalLink,
  Users,
  Image as ImageIcon,
  Music,
  Clapperboard,
  Circle,
  FileText,
  Share2,
  SendHorizontal,
} from 'lucide-react';
import SidebarFooter from './SidebarFooter';
import type { AuthUser } from '../../types';
import { END_FRAME_LIBRARY_LABEL, TOP_LAYER_LIBRARY_LABEL } from '../../../shared/materialLibrary';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  currentUser: AuthUser;
}

interface MenuItem {
  id: string;
  label: string;
  icon: any;
  subItems?: { id: string; label: string }[];
}

function isSubTabActive(activeTab: string, subId: string) {
  if (activeTab === subId) return true;
  if (subId === 'production' && activeTab.startsWith('production#')) return true;
  return false;
}

export default function Sidebar({ activeTab, setActiveTab, currentUser }: SidebarProps) {
  const [isOpen, setIsOpen] = React.useState(true);
  const [expandedItems, setExpandedItems] = React.useState<string[]>(['group-video', 'group-material']);

  const toggleExpand = (id: string) => {
    setExpandedItems(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const canManageAccounts = currentUser.accountType === 'Primary' && currentUser.roleCode === 'super_admin';

  const navGroups = [
    {
      title: '工作空间',
      items: [
        { id: 'dashboard', label: '控制台', icon: LayoutDashboard },
      ]
    },
    {
      title: '视频生产',
      id: 'group-video',
      items: [
        { 
          id: 'books-management', 
          label: '书籍管理', 
          icon: BookOpen,
          subItems: [
            { id: 'books', label: '小说库' },
            { id: 'tomato-novels', label: '小说监控' },
          ]
        },
        { 
          id: 'video-management', 
          label: '视频管理', 
          icon: Video,
          subItems: [
            { id: 'production', label: '制作视频' },
            { id: 'tasks', label: '视频库' },
          ]
        }
      ]
    },
    {
      title: '素材中台',
      id: 'group-material',
      items: [
        { 
          id: 'materials', 
          label: '资源库管理', 
          icon: Library,
          subItems: [
            { id: 'materials-bg', label: '背景图库' },
            { id: 'materials-music', label: '音频库' },
            { id: 'materials-end', label: END_FRAME_LIBRARY_LABEL },
            { id: 'materials-top', label: TOP_LAYER_LIBRARY_LABEL },
          ]
        },
      ]
    },
    {
      title: '配置中心',
      items: [
        { id: 'ai-templates', label: 'AI 文案模板', icon: FileText },
        ...(canManageAccounts ? [{ id: 'settings-accounts', label: '账号管理', icon: Users }] : []),
        { id: 'distribution-records', label: '分发记录', icon: Share2 },
      ]
    }
  ];

  const renderItem = (item: MenuItem) => {
    const isExpanded = expandedItems.includes(item.id);
    const hasSubItems = item.subItems && item.subItems.length > 0;
    const isActive =
      activeTab === item.id || item.subItems?.some((s) => isSubTabActive(activeTab, s.id));

    return (
      <div key={item.id} className="space-y-1">
        <button
          onClick={() => {
            if (hasSubItems) {
              toggleExpand(item.id);
            } else {
              setActiveTab(item.id);
            }
          }}
          className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg transition-all group ${
            isActive && !hasSubItems
              ? 'bg-blue-50 text-blue-700 font-semibold' 
              : 'hover:bg-slate-50 text-slate-600 hover:text-slate-900 font-medium'
          }`}
        >
          <div className="flex items-center gap-3">
            <item.icon size={18} className={isActive ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-600'} />
            {isOpen && <span className="text-sm">{item.label}</span>}
          </div>
          {isOpen && hasSubItems && (
            <ChevronDown 
              size={14} 
              className={`transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''} text-slate-300`} 
            />
          )}
        </button>

        {isOpen && hasSubItems && (
          <div
            className={`overflow-hidden space-y-1 ml-4 transition-[max-height,opacity] duration-200 ${
              isExpanded ? 'max-h-64 opacity-100' : 'max-h-0 opacity-0 pointer-events-none'
            }`}
          >
            {item.subItems?.map((sub) => (
              <button
                key={sub.id}
                onClick={() => setActiveTab(sub.id)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-all text-xs font-medium ${
                  isSubTabActive(activeTab, sub.id)
                    ? 'text-blue-600'
                    : 'text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Circle
                  size={8}
                  fill={isSubTabActive(activeTab, sub.id) ? 'currentColor' : 'none'}
                  className={isSubTabActive(activeTab, sub.id) ? 'text-blue-600' : 'text-slate-300'}
                />
                <span>{sub.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`h-screen bg-white text-slate-600 flex flex-col transition-all duration-300 ${isOpen ? 'w-60' : 'w-16'} border-r border-slate-200 z-50`}>
      <div className="h-16 flex items-center px-4 justify-between border-b border-slate-50">
        {isOpen ? (
          <div className="flex items-center gap-2.5 overflow-hidden whitespace-nowrap">
            <div className="w-7 h-7 rounded bg-blue-600 flex items-center justify-center shrink-0">
              <Video size={16} className="text-white" />
            </div>
            <span className="font-bold text-slate-800 tracking-tight text-sm">小说视频生产平台</span>
          </div>
        ) : (
          <div className="w-8 h-8 rounded bg-blue-600 flex items-center justify-center mx-auto shrink-0">
            <Video size={16} className="text-white" />
          </div>
        )}
      </div>

      <nav className="flex-1 px-2.5 py-4 space-y-6 overflow-y-auto custom-scrollbar">
        {navGroups.map((group, idx) => (
          <div key={idx} className="space-y-1">
            {isOpen && (
              <div className="px-3 text-[10px] font-bold text-slate-400 uppercase tracking-[0.1em] mb-2">
                {group.title}
              </div>
            )}
            <div className="space-y-1">
              {group.items.map(item => renderItem(item))}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-4 bg-slate-50/50 border-t border-slate-100">
        <SidebarFooter isOpen={isOpen} />
      </div>
    </div>
  );
}
