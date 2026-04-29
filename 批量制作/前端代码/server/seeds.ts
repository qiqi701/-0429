import type { AIPromptTemplate, DistributionRecord } from '../shared/types';
import { buildStoredUserAccount, type StoredUserAccount } from './auth';

export const DEFAULT_AI_TEMPLATES: AIPromptTemplate[] = [
  {
    id: 'TPL001',
    name: '改开头',
    type: 'Rewrite',
    prompt: '1. 只改前800字\n2. 不改变剧情走向\n3. 不新增设定\n4. 强化冲突、悬念、身份差、危险感\n5. 尽量前3句话内出现核心矛盾\n6. 避免铺垫型开头',
    weight: 0,
    isActive: true,
    remark: '',
    createdAt: '2026-04-17 14:26:41',
  },
  {
    id: 'TPL002',
    name: '前8000字重新改写2500字',
    type: 'Rewrite',
    prompt: '将前8000字缩写并改写为2500字左右的高潮集锦，保留核心人物动机，增强节奏感。',
    weight: 0,
    isActive: true,
    remark: '',
    createdAt: '2026-04-14 18:25:42',
  },
];

export const DEFAULT_DISTRIBUTION_RECORDS: DistributionRecord[] = [
  {
    id: '5048398593640108032',
    videoNames: ['自动生成-订婚宴让', '4.18-方菲-订婚宴让'],
    pushCount: 4,
    successCount: 4,
    failureCount: 0,
    createdAt: '2026-04-20 02:19:51',
    updatedAt: '2026-04-20 02:19:51',
  },
  {
    id: '5046201385611395072',
    videoNames: ['4.15-张玉铭-直播回'],
    pushCount: 8,
    successCount: 7,
    failureCount: 1,
    createdAt: '2026-04-15 15:45:12',
    updatedAt: '2026-04-15 15:46:00',
  },
];

export function createDefaultUserAccounts(): StoredUserAccount[] {
  return [
    buildStoredUserAccount({
      id: '1',
      username: 'admin',
      nickname: '主账户',
      roleGroup: '主账户',
      roleCode: 'super_admin',
      accountType: 'Primary',
      parentAccountId: null,
      teamLeader: 'system',
      email: '',
      mobile: '',
      lastLogin: '-',
      createdAt: '2026-04-28 10:00:00',
      isActive: true,
      status: 'Active',
    }),
    buildStoredUserAccount({
      id: '121',
      username: 'denghw',
      nickname: '邓惠文',
      roleGroup: '子账号',
      roleCode: 'editor',
      accountType: 'SubAccount',
      parentAccountId: '1',
      teamLeader: 'admin',
      email: '1263515208@qq.com',
      mobile: '',
      lastLogin: '2026-04-20 14:31:17',
      createdAt: '2026-04-20 11:03:49',
      isActive: true,
      status: 'Active',
    }),
    buildStoredUserAccount({
      id: '71',
      username: 'fff',
      nickname: '方菲',
      roleGroup: '子账号',
      roleCode: 'editor',
      accountType: 'SubAccount',
      parentAccountId: '1',
      teamLeader: 'admin',
      email: '',
      mobile: '',
      lastLogin: '2026-04-18 20:56:44',
      createdAt: '2026-01-05 17:54:55',
      isActive: true,
      status: 'Active',
    }),
  ];
}
