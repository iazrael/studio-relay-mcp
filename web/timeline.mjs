const validSpan = item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.start >= 0 && item.end > item.start;

// 不修改输入；预排只移动画面，其他轨道仍使用工程时间。
export function buildTimeline({shots = [], captions = [], voice = [], bgm = [], mode = 'original'} = {}) {
  const picture = [], unplaced = [];
  let cursor = 0, blocked = false;
  for (const shot of shots) {
    if (mode === 'draft') {
      if (blocked || !Number.isFinite(shot.duration) || shot.duration <= 0) {
        blocked = true;
        unplaced.push(shot);
      } else {
        picture.push({...shot, start:cursor, end:cursor + shot.duration});
        cursor += shot.duration;
      }
    } else if (validSpan(shot)) picture.push({...shot});
    else unplaced.push(shot);
  }
  const spans = list => list.filter(validSpan).map(item => ({...item}));
  const result = {picture, unplaced, captions:spans(captions), voice:spans(voice), bgm:spans(bgm)};
  result.end = Math.max(0, ...[result.picture, result.captions, result.voice, result.bgm].flat().map(item => item.end));
  return result;
}
