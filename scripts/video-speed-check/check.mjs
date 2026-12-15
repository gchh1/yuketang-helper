import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const site = 'https://changjiang.yuketang.cn';
const videoPath = /^\/ai-workspace\/lms-graph\/\d+\/video\/\d+\/?$/;
const playerSelector = '.xt_video_player_container:visible';

function isCourseVideo(address) {
  const url = new URL(address);
  return url.origin === site && videoPath.test(url.pathname);
}

function playbackState(video, options) {
  return video.evaluate(media => ({
    foreground: !document.hidden && document.hasFocus(),
    playing: media.isConnected && !media.paused && !media.ended && !media.seeking && media.readyState >= 2,
    rate: media.playbackRate,
    position: media.currentTime,
  }), undefined, options);
}

async function waitForVideo(browser, context) {
  const deadline = Date.now() + 10 * 60 * 1000;
  let explained = false;
  while (browser.isConnected() && context.pages().length && Date.now() < deadline) {
    for (const page of context.pages()) {
      if (!isCourseVideo(page.url())) continue;
      const player = page.locator(playerSelector).filter({ has: page.locator('video:visible') });
      const video = player.locator('video:visible');
      if (await player.count() !== 1 || await video.count() !== 1) continue;
      const state = await playbackState(video, { timeout: 500 }).catch(() => null);
      if (!state?.foreground || !state.playing) continue;
      if (state.rate === 1) return page;
      if (!explained) {
        console.log('请先在播放器菜单选 1.00X，并让视频继续播放。');
        explained = true;
      }
    }
    await wait(400);
  }
  throw new Error('等待结束。请打开一条学习空间视频，使页面保持前台并以 1.00X 播放。');
}

export async function verifyNativeSpeed(page, report = () => {}) {
  const videoPage = page.url();
  const player = page.locator(playerSelector).filter({ has: page.locator('video:visible') });
  const video = await player.locator('video:visible').elementHandle({ timeout: 2000 });
  const button = player.locator('xt-speedbutton:visible');
  const label = button.locator('xt-speedvalue');
  const option = button.locator('xt-speedlist li[data-speed="2"]');

  async function readPlayingState() {
    if (page.url() !== videoPage) throw new Error('已切换页面，本次验证结束。');
    const state = await playbackState(video);
    if (!state.foreground || !state.playing) {
      throw new Error('视频暂停、缓冲或页面失去焦点，本次验证中断。');
    }
    return state;
  }

  const before = await readPlayingState();
  if (before.rate !== 1) throw new Error('验证需要从 1.00× 开始。');

  const clickTrace = await button.evaluateHandle(control => {
    const events = [];
    const types = ['pointerdown', 'pointerup', 'click'];
    const record = event => {
      const target = event.target.closest?.('xt-speedlist li[data-speed="2"]');
      if (!target || !control.contains(target)) return;
      events.push({ type: event.type, trusted: event.isTrusted, active: navigator.userActivation.isActive });
    };
    for (const type of types) document.addEventListener(type, record, true);
    return {
      finish() {
        for (const type of types) document.removeEventListener(type, record, true);
        return events;
      },
    };
  }, undefined, { timeout: 3000 }).catch(() => null);

  try {
    try {
      await label.hover({ timeout: 3000 });
      await option.waitFor({ state: 'visible', timeout: 3000 });
    } catch {
      throw new Error('悬停后未看到可用的 2.00X 菜单选项。');
    }

    await wait(250);
    await readPlayingState();
    try {
      const box = await option.boundingBox({ timeout: 1000 });
      if (!box) throw new Error('菜单已关闭。');
      const centerX = box.x + box.width / 2;
      await page.mouse.move(centerX, box.y + box.height * 0.75, { steps: 12 });
      await page.mouse.move(centerX, box.y + box.height / 2, { steps: 3 });
      await wait(200);
      await readPlayingState();
      await option.click({ timeout: 3000 });
    } catch {
      throw new Error('倍速菜单已出现，但未能点击 2.00X 选项。');
    }
  } finally {
    if (clickTrace) {
      const events = await clickTrace.evaluate(trace => trace.finish()).catch(() => []);
      await clickTrace.dispose();
      const click = events.find(event => event.type === 'click');
      report(click
        ? `2.00X 选项收到点击。isTrusted=${click.trusted}，用户激活=${click.active}。`
        : `未在 2.00X 选项记录到点击。记录的事件为 ${events.map(event => event.type).join('、') || '无'}。`);
    }
  }

  let state = await readPlayingState();
  const changeDeadline = performance.now() + 1500;
  while (state.rate !== 2 && performance.now() < changeDeadline) {
    await wait(100);
    state = await readPlayingState();
  }
  if (state.rate !== 2) {
    throw new Error(`点击 2.00X 后，实际倍速仍为 ${state.rate.toFixed(2)}×。`);
  }

  const startedAt = performance.now();
  const startedPosition = state.position;
  while (performance.now() - startedAt < 3000) {
    await wait(250);
    state = await readPlayingState();
    if (state.rate !== 2) throw new Error(`倍速曾切到 2.00×，随后回到 ${state.rate.toFixed(2)}×。`);
  }
  const elapsed = (performance.now() - startedAt) / 1000;
  const advanced = state.position - startedPosition;
  if (Math.abs(advanced - 2 * elapsed) > 0.9) {
    throw new Error(`实际倍速读数为 2.00×，但 ${elapsed.toFixed(1)} 秒内视频只推进或跳转了 ${advanced.toFixed(1)} 秒。`);
  }
  return { rate: state.rate, label: (await label.textContent({ timeout: 1000 }))?.trim(), elapsed, advanced };
}

async function main() {
  const startUrl = process.argv[2] ?? `${site}/web`;
  if (process.argv[2] && !isCourseVideo(startUrl)) {
    throw new Error('可选参数必须是长江雨课堂学习空间的视频网址。');
  }

  const browser = await chromium.launch({ channel: 'msedge', headless: false });
  const closed = new Promise(done => browser.once('disconnected', done));
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    await page.goto(startUrl, { waitUntil: 'domcontentloaded' });
    console.log('请在打开的 Edge 窗口登录，打开一条学习空间视频并以 1.00X 播放。');
    const videoPage = await waitForVideo(browser, context);
    console.log('开始操作播放器的原生倍速菜单。请保持视频在前台。');
    const { rate, label, elapsed, advanced } = await verifyNativeSpeed(videoPage, console.log);
    console.log(`验证成功。实际倍速 ${rate.toFixed(2)}×，播放器显示 ${label || '未读取到'}，${elapsed.toFixed(1)} 秒内视频推进 ${advanced.toFixed(1)} 秒。`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`验证未通过。${error.message.split('\n')[0]}`);
  } finally {
    if (browser.isConnected()) {
      console.log('本次验证已结束。关闭此 Edge 窗口即可退出。');
      await closed;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(error => {
    process.exitCode = 1;
    console.error(error.message.split('\n')[0]);
  });
}
