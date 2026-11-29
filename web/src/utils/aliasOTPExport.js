import { buildOTPDirectLink } from "./clipboard.js";

const OTP_PATH_PREFIX = "/api/v1/otp?";

export function isAliasOTPExportable(alias) {
  return typeof alias?.otpUrlPath === "string" && alias.otpUrlPath.startsWith(OTP_PATH_PREFIX);
}

export function buildAliasOTPExportText(
  aliases,
  origin = globalThis.location?.origin,
) {
  if (!Array.isArray(aliases)) {
    throw new TypeError("邮箱导出数据格式无效。");
  }

  return aliases.map((alias) => {
    const address = typeof alias?.address === "string" ? alias.address.trim() : "";
    if (!address || /[\r\n]/.test(address)) {
      throw new TypeError("邮箱地址格式无效。");
    }
    const link = buildOTPDirectLink(alias?.otpUrlPath, origin);
    return `${address}----${link}`;
  }).join("\r\n");
}

function safeFilenamePart(value) {
  return (typeof value === "string" ? value : "")
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]+/g, "-")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 100) || "account";
}

export function downloadAliasOTPText(
  content,
  accountName,
  {
    document: documentRef = globalThis.document,
    url: urlRef = globalThis.URL,
  } = {},
) {
  if (typeof content !== "string") throw new TypeError("导出内容格式无效。");
  if (!documentRef?.body || typeof documentRef.createElement !== "function" ||
      typeof urlRef?.createObjectURL !== "function" || typeof urlRef?.revokeObjectURL !== "function") {
    throw new TypeError("当前环境不支持文件下载。");
  }
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const objectUrl = urlRef.createObjectURL(blob);
  let anchor;
  try {
    anchor = documentRef.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `${safeFilenamePart(accountName)}-otp.txt`;
    anchor.style.display = "none";
    documentRef.body.appendChild(anchor);
    anchor.click();
  } finally {
    setTimeout(() => urlRef.revokeObjectURL(objectUrl), 1000);
    if (typeof anchor?.remove === "function") anchor.remove();
    else if (anchor?.parentNode) anchor.parentNode.removeChild(anchor);
  }
}
