// Browser-only presentation. The simulator host decides when and where to show a feed.
const stage = document.querySelector('#stage');
const panel = document.querySelector('#mapTest');
const status = document.querySelector('#viewState');
const feed = Object.assign(document.createElement('canvas'), { width: 1088, height: 408 });
const brush = feed.getContext('2d');
const clips = {};
let showing, animation;

for (const side of ['left', 'right']) {
  const input = document.querySelector('#' + side + 'Clip');
  input.onchange = () => {
    const old = clips[side];
    if (old) {
      old.pause();
      URL.revokeObjectURL(old.src);
      delete clips[side];
    }
    if (input.files.length) {
      clips[side] = Object.assign(document.createElement('video'), {
        loop: true, muted: true, playsInline: true, src: URL.createObjectURL(input.files[0]),
      });
    }
    if (showing?.side === side) showTva(showing);
  };
}

function pattern(time, left) {
  brush.fillStyle = left ? '#102c48' : '#392818';
  brush.fillRect(0, 0, feed.width, feed.height);
  brush.fillStyle = left ? '#65c0ff' : '#ffb455';
  const offset = (time / 7 % 96) * (left ? -1 : 1);
  for (let x = offset - 96; x < feed.width; x += 96) {
    brush.fillRect(x, 30, 55, 12);
    brush.fillRect(x, 366, 55, 12);
  }
  brush.textAlign = 'center';
  brush.font = 'bold 92px sans-serif';
  brush.fillText(left ? '‹‹  左侧' : '右侧  ››', 544, 208);
  brush.fillStyle = 'white';
  brush.font = '38px sans-serif';
  brush.fillText('模拟画面   ' + (time / 1000).toFixed(1) + ' s', 544, 294);
}

export function showTva(view) {
  cancelAnimationFrame(animation);
  for (const clip of Object.values(clips)) clip.pause();
  feed.remove();
  panel.textContent = '仪表地图区 · 模拟';
  showing = view;
  if (view.cmd === '0') {
    status.textContent = '已收起';
    return;
  }
  const { box, side } = view;
  const label = side === 'left' ? '左侧' : '右侧';
  status.textContent = label + ' · ' + (box ? '中控 ' + box.w + ' × ' + box.h : '仪表模拟区');
  feed.removeAttribute('style');
  if (box) {
    Object.assign(feed.style, {
      left: box.x / 1920 * 100 + '%', top: box.y / 720 * 100 + '%',
      width: box.w / 1920 * 100 + '%', height: box.h / 720 * 100 + '%',
    });
    stage.append(feed);
  } else {
    panel.replaceChildren(feed);
  }
  const clip = clips[side];
  if (clip) clip.play().catch(() => {
    if (showing === view && clips[side] === clip) status.textContent = '无法播放，显示测试图';
  });
  function paint(time) {
    if (clip && !clip.paused && clip.readyState >= 2) {
      const scale = Math.max(feed.width / clip.videoWidth, feed.height / clip.videoHeight);
      const w = clip.videoWidth * scale, h = clip.videoHeight * scale;
      brush.drawImage(clip, (feed.width - w) / 2, (feed.height - h) / 2, w, h);
    } else {
      pattern(time, side === 'left');
    }
    animation = requestAnimationFrame(paint);
  }
  animation = requestAnimationFrame(paint);
}
feed.className = 'side-view';
