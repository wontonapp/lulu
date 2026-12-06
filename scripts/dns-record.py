"""List zone records or add the app A records pointing at the LAN host.

Only the app host and its short form are touched; every other record is read
only. Called by scripts/tls-dns.sh inside a throwaway container.
"""
import os
import sys

from tencentcloud.common import credential
from tencentcloud.common.profile.client_profile import ClientProfile
from tencentcloud.common.profile.http_profile import HttpProfile
from tencentcloud.dnspod.v20210323 import dnspod_client, models


def env(name):
    value = os.environ.get(name, "")
    if not value:
        raise SystemExit(f"missing {name}; call through scripts/tls-dns.sh")
    return value


DOMAIN = env("DNS_DOMAIN")
TARGET = env("DNS_TARGET")


def subdomain(host):
    suffix = "." + DOMAIN
    if not host.endswith(suffix):
        raise SystemExit(f"{host} is not under {DOMAIN}")
    return host[: -len(suffix)]


NAMES = (subdomain(env("DNS_APP_HOST")), subdomain(env("DNS_SHORT_HOST")))
PAGE = 3000


def client():
    cred = credential.Credential(
        os.environ["TENCENTCLOUD_SECRET_ID"],
        os.environ["TENCENTCLOUD_SECRET_KEY"],
    )
    http = HttpProfile()
    http.endpoint = "dnspod.tencentcloudapi.com"
    profile = ClientProfile()
    profile.httpProfile = http
    return dnspod_client.DnspodClient(cred, "", profile)


def list_all(api):
    records = []
    offset = 0
    while True:
        request = models.DescribeRecordListRequest()
        request.Domain = DOMAIN
        request.Offset = offset
        request.Limit = PAGE
        response = api.DescribeRecordList(request)
        page = response.RecordList or []
        records.extend(page)
        total = response.RecordCountInfo.TotalCount if response.RecordCountInfo else 0
        offset += PAGE
        if not page or offset >= total:
            return records


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else "list"
    api = client()
    records = list_all(api)

    if action == "list":
        print(f"{len(records)} records under {DOMAIN}")
        for record in records:
            print(f"{record.RecordId}\t{record.Name}\t{record.Type}\t{record.Value}\t{record.Line}\t{record.Status}")
        return

    if action != "add":
        raise SystemExit(f"unknown action {action}")

    by_name = {record.Name.lower(): record for record in records}
    for name in NAMES:
        existing = by_name.get(name)
        if existing is not None:
            if existing.Type == "A" and existing.Value == TARGET:
                print(f"{name}.{DOMAIN} already A -> {TARGET} (id {existing.RecordId})")
            else:
                print(f"{name}.{DOMAIN} exists: {existing.Type} {existing.Value} (id {existing.RecordId}), left alone")
            continue
        request = models.CreateRecordRequest()
        request.Domain = DOMAIN
        request.SubDomain = name
        request.RecordType = "A"
        request.RecordLine = "默认"
        request.Value = TARGET
        request.TTL = 600
        response = api.CreateRecord(request)
        print(f"created {name}.{DOMAIN} A -> {TARGET} (id {response.RecordId})")


if __name__ == "__main__":
    main()
