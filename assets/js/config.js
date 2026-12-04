((Dayflow) => {
  'use strict';

  const COLORS = ['coral', 'sage', 'sky', 'amber', 'violet'];
  const COLOR_HEX = {
    coral: '#d75f3b',
    sage: '#81947a',
    sky: '#7195aa',
    amber: '#c89a3d',
    violet: '#9a7cab'
  };
  const COLOR_NAMES = {
    coral: '朱砂',
    sage: '苔绿',
    sky: '雾蓝',
    amber: '麦金',
    violet: '紫藤'
  };
  Dayflow.config = {
    COLORS, COLOR_HEX, COLOR_NAMES,
  };
})(globalThis.Dayflow);
