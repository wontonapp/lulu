#!/usr/bin/env node
// Static contract for the sandbox egress proxy rules. Run in CI/up.sh checks;
// the Docker behaviour test lives in scripts/confine-probe.sh's sibling.
import fs from 'node:fs'
import path from 'node:path'
const hostIp = process.env.ATELIER_HOST_IP ?? '192.0.2.10'
const domain = process.env.ATELIER_DOMAIN ?? 'atelier.test'
const conf = fs.readFileSync(process.env.SQUID_CONF ?? path.join(import.meta.dirname, 'squid.conf'), 'utf8')
const fails = []
const has = (needle) => conf.includes(needle)
const must = (ok, label) => { if (!ok) fails.push(label) }

must(/http_port (?:\S+:)?3128/.test(conf), 'listens on 3128')
must(/http_port (?:\S+:)?3129/.test(conf), 'connector listener on 3129')
for (const net of ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10']) {
  must(has(net), `denies ${net}`)
}
must(has(`.${domain}`), `denies *.${domain}`)
const box = new RegExp(`acl box_host dst ${hostIp.replaceAll('.', '\\.')}`)
must(box.test(conf), 'allows only the box host explicitly')
must(box.test(conf) && /acl app_ports port 3020 3026/.test(conf), 'names the app ports')
must(/^http_access deny sandbox app_ports$/m.test(conf), 'denies the app entry through the proxy')
must(/^http_access allow sandbox !mcp_port box_host preview_ports$/m.test(conf), 'box host only opens preview ports')
must(/http_access deny blocked_domains/.test(conf), 'denies LAN names before the box host rule')
must(conf.indexOf('http_access deny blocked_domains') < conf.lastIndexOf('http_access allow sandbox !mcp_port box_host preview_ports'), 'domain deny comes first')
must(conf.indexOf('http_access deny sandbox app_ports') < conf.indexOf('http_access allow sandbox !mcp_port box_host preview_ports'), 'app deny comes first')
must(/acl preview_ports port 3024 3027/.test(conf), 'box host only opens preview ports')
must(/safe_ports port 80 443 3020 3024 3027/.test(conf), 'preview ports are safe ports')

must(/include \/etc\/squid\/connector-acl\/\*\.conf/.test(conf), 'includes per-container connector ACLs')
must(conf.indexOf('http_access deny mcp_port') < conf.indexOf('http_access allow sandbox !mcp_port box_host preview_ports'), 'undeclared connector traffic denied before the general allow')
for (const rule of ['http_access deny mcp_port !mcp_safe_ports', 'http_access deny mcp_port blocked', 'http_access deny mcp_port blocked_domains', 'http_access deny mcp_port box_host']) {
  must(conf.includes(rule), `connector rules: ${rule}`)
  must(conf.indexOf(rule) < conf.indexOf('include /etc/squid/connector-acl'), `${rule} comes before includes`)
}
must(/http_access deny all/.test(conf), 'default deny')
must(!/http_access allow all/.test(conf), 'no allow all')
must(/cache deny all|no_cache deny all/.test(conf), 'uncached')
must(/ssl_ports port 443/.test(conf), 'CONNECT only to 443')

must(conf.includes('acl api_connector src 10.202.0.1'), 'allows the API process as connector source')
must(conf.indexOf('acl api_connector src') < conf.indexOf('include /etc/squid/connector-acl'), 'API source rule comes before the per-container includes')
must(conf.indexOf('http_access deny mcp_port box_host') < conf.indexOf('http_access allow mcp_port api_connector'), 'hard denies still apply to the API source')

if (fails.length > 0) {
  console.error(`squid.conf: ${fails.join('; ')}`)
  process.exit(1)
}
console.log('squid.conf ok')
