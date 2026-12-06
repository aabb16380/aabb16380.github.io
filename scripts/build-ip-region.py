"""Build province/country lookup shards from a DB-IP City Lite .csv.gz snapshot."""

import argparse
import csv
import gzip
import ipaddress
import json
from pathlib import Path

PROVINCES = dict(zip(
    ('Anhui Beijing Chongqing Fujian Gansu Guangdong Guangxi Guizhou Hainan Hebei '
     'Heilongjiang Henan Hubei Hunan Jiangsu Jiangxi Jilin Liaoning Ningxia Qinghai '
     'Shaanxi Shandong Shanghai Shanxi Sichuan Tianjin Tibet Xinjiang Yunnan Zhejiang '
     'Inner_Mongolia').split(),
    '安徽 北京 重庆 福建 甘肃 广东 广西 贵州 海南 河北 黑龙江 河南 湖北 湖南 江苏 江西 吉林 辽宁 宁夏 青海 陕西 山东 上海 山西 四川 天津 西藏 新疆 云南 浙江 内蒙古'.split(),
))


def aggregate(source):
    current = None
    with gzip.open(source, 'rt', encoding='utf-8', newline='') as file:
        for start, end, _, country, region, *_ in csv.reader(file):
            if country == 'ZZ':
                continue
            if country == 'CN' and region:
                country = PROVINCES.get(region.replace(' ', '_'), 'CN')
            first = ipaddress.ip_address(start)
            low, high = int(first), int(ipaddress.ip_address(end))
            if current and first.version == current[0] and low == current[2] + 1 and country == current[3]:
                current = (first.version, current[1], high, country)
            else:
                if current:
                    yield current
                current = (first.version, low, high, country)
    if current:
        yield current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    shards = {}
    for version, low, high, country in aggregate(args.source):
        shift = 28 if version == 4 else 120
        for shard in range(low >> shift, (high >> shift) + 1):
            start = max(low, shard << shift)
            end = min(high, ((shard + 1) << shift) - 1)
            bounds = [start, end] if version == 4 else [f'{n:032x}' for n in (start, end)]
            shards.setdefault((version, shard), []).append([*bounds, country])
    for (version, shard), rows in shards.items():
        data = json.dumps(rows, ensure_ascii=False, separators=(',', ':'))
        width = 1 if version == 4 else 2
        filename = args.output / f'{version}-{shard:0{width}x}.json.gz'
        filename.write_bytes(gzip.compress(data.encode(), compresslevel=6, mtime=0))
    files = sorted(path.name.removesuffix('.json.gz') for path in args.output.glob('*.json.gz'))
    (args.output / 'index.json').write_text(json.dumps(files, separators=(',', ':')), encoding='utf-8')


if __name__ == '__main__':
    main()
