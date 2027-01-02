/**
 * @license
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import type { WebShellLanguage } from '../../i18n';

interface InspectorMessageCopy {
  composition: string;
  ofEstimates: string;
  ofCategory: string;
  largest: string;
  inspect: string;
  overview: string;
  skillTool: string;
  preview: string;
  truncated: string;
  unavailable: string;
  formats: { markdown: string; json: string; text: string };
}

export const inspectorMessages: Record<WebShellLanguage, InspectorMessageCopy> =
  {
    en: {
      composition: 'Estimated composition',
      ofEstimates: '% of estimates',
      ofCategory: '% of category',
      largest: 'Largest category',
      inspect: 'Inspect',
      overview: 'Back to overview',
      skillTool: 'Skill tool',
      preview: 'Current session context · Read only',
      truncated: 'Truncated (bytes shown / total)',
      unavailable: 'Item unavailable. Refresh to try again.',
      formats: { markdown: 'Markdown', json: 'JSON', text: 'Text' },
    },
    'zh-CN': {
      composition: '估算构成',
      ofEstimates: '占估算总量',
      ofCategory: '占所属分类',
      largest: '占用最多',
      inspect: '查看',
      overview: '返回总览',
      skillTool: 'Skill 工具',
      preview: '当前会话上下文只读预览',
      truncated: '已截断（显示字节数 / 总字节数）',
      unavailable: '该条目不可用，请刷新后重试。',
      formats: { markdown: 'Markdown', json: 'JSON', text: '文本' },
    },
    'zh-TW': {
      composition: '估算構成',
      ofEstimates: '佔估算總量',
      ofCategory: '佔所屬分類',
      largest: '佔用最多',
      inspect: '檢視',
      overview: '返回總覽',
      skillTool: 'Skill 工具',
      preview: '目前工作階段上下文唯讀預覽',
      truncated: '已截斷（顯示位元組數 / 總位元組數）',
      unavailable: '此項目無法使用，請重新整理後再試。',
      formats: { markdown: 'Markdown', json: 'JSON', text: '文字' },
    },
    ru: {
      composition: 'Структура (оценка)',
      ofEstimates: '% от суммы оценок',
      ofCategory: '% от категории',
      largest: 'Больше всего занимает',
      inspect: 'Просмотр',
      overview: 'Назад к обзору',
      skillTool: 'Инструмент Skill',
      preview: 'Контекст текущего сеанса · Только чтение',
      truncated: 'Обрезано (байт показано / всего)',
      unavailable: 'Элемент недоступен. Обновите и повторите попытку.',
      formats: { markdown: 'Markdown', json: 'JSON', text: 'Текст' },
    },
    ar: {
      composition: 'التوزيع التقديري',
      ofEstimates: '% من المجموع التقديري',
      ofCategory: '% من الفئة',
      largest: 'الفئة الأكبر',
      inspect: 'عرض',
      overview: 'العودة إلى النظرة العامة',
      skillTool: 'أداة المهارات',
      preview: 'سياق الجلسة الحالية · للقراءة فقط',
      truncated: 'تم الاقتطاع (البايتات المعروضة / الإجمالي)',
      unavailable: 'العنصر غير متاح. حدّث وحاول مرة أخرى.',
      formats: { markdown: 'Markdown', json: 'JSON', text: 'نص' },
    },
    ja: {
      composition: '推定内訳',
      ofEstimates: '推定合計に占める割合',
      ofCategory: 'カテゴリ内の割合',
      largest: '最も多いカテゴリ',
      inspect: '表示',
      overview: '概要に戻る',
      skillTool: 'Skill ツール',
      preview: '現在のセッションのコンテキスト · 読み取り専用',
      truncated: '省略されました（表示バイト数 / 合計）',
      unavailable: '項目を利用できません。更新して再試行してください。',
      formats: { markdown: 'マークダウン', json: 'JSON', text: 'テキスト' },
    },
  };
