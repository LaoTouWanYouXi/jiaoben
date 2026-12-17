// NS论坛签到 — Egern 版
// 由 QX 版 Nodeseek_NsCheckin.js（ZenmoFeiShi/Qx）转换：业务逻辑原样保留，
// 仅把 QX 的 $prefs / $task.fetch / $request / $notify / $done 换成 Egern 的 ctx.* API。
// 配合 nodeseek-checkin.yaml 模块使用（请求头捕获 + 每天 00:01 定时签到 + MITM 域名）。
// 获取方式：登录 NodeSeek 后点击个人头像进入信息页面，触发捕获；成功会通知。

export default async function (ctx) {
  const $prefs = {
    valueForKey: (key) => ctx.storage.get(key),
    setValueForKey: (value, key) => { ctx.storage.set(key, String(value)); return true; },
  };
  const $notify = (title, subtitle, body) =>
    ctx.notify({ title: title || "", subtitle: subtitle || "", body: body || "" });

  const NS_HEADER_KEY = "NS_NodeseekHeaders";
  const NEED_KEYS = [
    "Connection", "Accept-Encoding", "Priority", "Content-Type", "Origin",
    "refract-sign", "User-Agent", "refract-key", "Sec-Fetch-Mode", "Cookie",
    "Host", "Referer", "Accept-Language", "Accept",
  ];
  // 签到重放真正必需的请求头，缺了就明确通知，避免以为获取成功
  const CRITICAL_KEYS = ["Cookie", "refract-sign", "refract-key"];

  function pickNeedHeaders(src = {}) {
    const dst = {};
    const lower = {};
    for (const k of Object.keys(src)) lower[k.toLowerCase()] = src[k];
    for (const k of NEED_KEYS) {
      const v = src[k] ?? lower[k.toLowerCase()];
      if (v !== undefined) dst[k] = v;
    }
    return dst;
  }

  if (ctx.request) {
    // 捕获模式：保存请求头后放行原请求
    const headers = {};
    const raw = ctx.request.headers;
    try {
      if (raw && typeof raw.forEach === "function") raw.forEach((v, k) => { headers[k] = v; });
      else if (raw && typeof raw.entries === "function") for (const [k, v] of raw.entries()) headers[k] = v;
    } catch (e) {}
    // forEach 可能只枚举到部分请求头（QQ 音乐实测只拿到 4 个），
    // 再用 get() 按必需头名补齐，避免 Cookie/refract-* 抓不到
    if (raw && typeof raw.get === "function") {
      for (const name of NEED_KEYS) {
        if (headers[name] || headers[name.toLowerCase()]) continue;
        try {
          const v = raw.get(name);
          if (v) headers[name] = v;
        } catch (e) {}
      }
    }

    const picked = pickNeedHeaders(headers);
    if (!Object.keys(picked).length) {
      console.log("[NS] picked headers empty");
      $notify("NS Headers 获取失败", "", "未获取到指定请求头，请重新再试一次。");
      return;
    }
    const ok = $prefs.setValueForKey(JSON.stringify(picked), NS_HEADER_KEY);
    const missing = CRITICAL_KEYS.filter((k) => !picked[k]);
    console.log("[NS] saved picked headers, keys:", Object.keys(picked).join(","));
    if (!ok) {
      $notify("NS Headers 保存失败", "", "写入持久化存储失败，请检查配置。");
    } else if (missing.length) {
      $notify("NS Headers 获取不完整", "", "已保存，但缺少 " + missing.join("、") + "，签到可能失败，请确认已登录后重新进入个人页面。");
    } else {
      $notify("NS Headers 获取成功", "", "指定请求头已持久化保存（Cookie、refract-sign、refract-key 齐全），每天 00:01 自动签到。");
    }
    return;
  }

  // 定时模式：读取已保存请求头，重放签到请求
  const rawSaved = $prefs.valueForKey(NS_HEADER_KEY);
  if (!rawSaved) {
    $notify("NS签到结果", "无法签到", "本地没有已保存的请求头，请先抓包访问一次个人页面。");
    return;
  }
  let savedHeaders = {};
  try {
    savedHeaders = JSON.parse(rawSaved) || {};
  } catch (e) {
    console.log("[NS] parse saved headers failed:", e);
    $notify("NS签到结果", "无法签到", "本地保存的请求头数据损坏，请重新访问一次个人页面。");
    return;
  }

  const headers = {
    Connection: savedHeaders["Connection"] || "keep-alive",
    "Accept-Encoding": savedHeaders["Accept-Encoding"] || "gzip, deflate, br",
    Priority: savedHeaders["Priority"] || "u=3, i",
    "Content-Type": savedHeaders["Content-Type"] || "text/plain;charset=UTF-8",
    Origin: savedHeaders["Origin"] || "https://www.nodeseek.com",
    "refract-sign": savedHeaders["refract-sign"] || "",
    "User-Agent": savedHeaders["User-Agent"] ||
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7.2 Mobile/15E148 Safari/604.1",
    "refract-key": savedHeaders["refract-key"] || "",
    "Sec-Fetch-Mode": savedHeaders["Sec-Fetch-Mode"] || "cors",
    Cookie: savedHeaders["Cookie"] || "",
    Host: savedHeaders["Host"] || "www.nodeseek.com",
    Referer: savedHeaders["Referer"] || "https://www.nodeseek.com/sw.js?v=0.3.33",
    "Accept-Language": savedHeaders["Accept-Language"] || "zh-CN,zh-Hans;q=0.9",
    Accept: savedHeaders["Accept"] || "*/*",
  };

  let resp;
  try {
    resp = await ctx.http.post("https://www.nodeseek.com/api/attendance?random=true", {
      headers,
      body: "",
      // 与 QX $task.fetch 对齐：Cookie 头原样发送，omit 可能丢弃手动 Cookie
      credentials: "include",
    });
  } catch (reason) {
    const err = reason && reason.error ? String(reason.error) : String((reason && reason.message) || reason || "");
    console.log("[NS签到] request error:", err);
    $notify("NS签到结果", "请求错误", err);
    return;
  }

  const status = resp.status;
  const body = (await resp.text()) || "";
  let msg = "";
  try {
    const obj = JSON.parse(body);
    msg = obj && obj.message ? String(obj.message) : "";
    console.log("[NS签到] parsed message:", msg || "(empty)");
  } catch (e) {
    console.log("[NS签到] JSON parse failed:", e);
  }

  if (status === 403) {
    $notify("NS签到结果", "403 风控", "暂时被风控，稍后再试\n" + (msg ? "内容：" + msg : "响应体：" + body));
  } else if (status === 500) {
    $notify("NS签到结果", "500 服务器错误", msg || body || "服务器错误(500)，无返回内容");
  } else if (status >= 200 && status < 300) {
    $notify("NS签到结果", "签到成功", msg || "NS签到成功，但未返回 message");
  } else {
    $notify("NS签到结果", "请求异常 " + status, msg || body || "请求失败，status=" + status);
  }
}
