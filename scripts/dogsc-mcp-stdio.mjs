#!/usr/bin/env node
/**
 * DogSC Windows — 标准 MCP stdio JSON-RPC 2.0 入口（F8）
 *
 * 将标准输入/输出（每行一条 JSON-RPC 2.0 消息）转发至本机运行中的 DogSC MCP Server（DOGSC_MCP_URL）。
 */
import * as readline from 'node:readline'

const endpoint = (process.env.DOGSC_MCP_URL || '').trim()
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', async line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } }) + '\n'
    )
    return
  }

  if (!endpoint) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id ?? null,
        error: { code: -32001, message: '未设置 DOGSC_MCP_URL，请先在 DogSC 应用内启用本地 MCP 服务并复制地址' },
      }) + '\n'
    )
    return
  }

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed),
    })
    const text = await resp.text()
    process.stdout.write(text.trim() + '\n')
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id ?? null,
        error: { code: -32002, message: `连接 DogSC MCP 服务失败：${err instanceof Error ? err.message : String(err)}` },
      }) + '\n'
    )
  }
})
