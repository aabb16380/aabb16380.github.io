const names = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
const shards = new Map();
const directory = new URL('./ip-region/dbip-202612/', import.meta.url);
let index;

async function loadIndex() {
  if (!index) {
    index = fetch(new URL('index.json', directory))
      .then(response => {
        if (!response.ok) throw new Error('IP region index unavailable');
        return response.json();
      })
      .then(files => new Set(files))
      .catch(error => {
        index = null;
        throw error;
      });
  }
  return index;
}

function ipv4Value(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
    return null;
  }
  return parts.reduce((value, part) => value * 256 + Number(part), 0);
}

function addressKey(ip) {
  if (!ip.includes(':')) {
    const number = ipv4Value(ip);
    return number === null ? null : { family: 4, shard: (number >>> 28).toString(16), value: number };
  }
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return addressKey(mapped[1]);
  const halves = ip.toLowerCase().split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(missing).fill('0'), ...right];
  if (parts.some(part => !/^[\da-f]{1,4}$/.test(part))) return null;
  const value = parts.map(part => part.padStart(4, '0')).join('');
  if (value.startsWith('00000000000000000000ffff')) {
    const number = parseInt(value.slice(24), 16);
    return { family: 4, shard: (number >>> 28).toString(16), value: number };
  }
  return { family: 6, shard: value.slice(0, 2), value };
}

function search(rows, value) {
  let low = 0;
  let high = rows.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const [start, end, region] = rows[mid];
    if (value < start) high = mid - 1;
    else if (value > end) low = mid + 1;
    else return /^[A-Z]{2}$/.test(region) ? names.of(region) : region;
  }
  return null;
}

export async function ipRegion(ip) {
  if (!ip) return null;
  const parsed = addressKey(ip);
  if (!parsed) return null;
  const id = parsed.family + '-' + parsed.shard;
  if (!(await loadIndex()).has(id)) return null;
  if (!shards.has(id)) {
    const path = new URL(id + '.json.gz', directory);
    shards.set(id, fetch(path)
      .then(response => {
        if (!response.ok) throw new Error('IP region data unavailable');
        const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
        return new Response(stream).json();
      })
      .catch(error => {
        shards.delete(id);
        throw error;
      }));
  }
  return search(await shards.get(id), parsed.value);
}
