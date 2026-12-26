import { readFileSync, existsSync } from "node:fs"

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]
const LONG_MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]

function readPhotos() {
  const path = "src/_data/photos.json"

  if (!existsSync(path)) return {}

  return JSON.parse(readFileSync(path, "utf8"))
}

function key(date) {
  return new Date(date).toISOString().slice(0, 10)
}

function slugify(text) {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
}

const YOUTH_DIVISIONS = ["Senior", "Junior"]

function readRegistry() {
  return JSON.parse(readFileSync("src/_data/players.json", "utf8"))
}

function byOfficialName(registry) {
  return new Map(registry.flatMap(p => [[p.name, p], ...p.aliases.map(a => [a, p])]))
}

function buildPlayers(events) {
  const registry = readRegistry()
  const canonical = byOfficialName(registry)
  const players = new Map()

  for (const post of events) {
    for (const tournament of post.data.tournaments ?? []) {
      for (const division of tournament.divisions) {
        for (const entry of division.players) {
          const info = canonical.get(entry.name)
          const name = info?.name ?? entry.name

          if (!players.has(name)) players.set(name, { name, display: info?.nickname ?? name, slug: slugify(info?.nickname ?? name), photo: info?.photo ?? null, majors: info?.majors ?? [], wins: [], entries: [] })

          const result = { post, tournament, division: tournament.divisions.length > 1 ? division.name : null, youth: YOUTH_DIVISIONS.includes(division.name), place: entry.place, record: entry.record }
          players.get(name).entries.push(result)

          if (entry.place === 1) players.get(name).wins.push(result)
        }
      }
    }
  }

  const hidden = new Set(registry.filter(p => p.hidden).map(p => p.name))

  return [...players.values()].filter(p => !hidden.has(p.name)).sort((a, b) => b.wins.length - a.wins.length || a.display.localeCompare(b.display, "pt-BR"))
}

const RANKING_MIN = 4
const RANKING_Z = 1.96
const RANKING_PRESENCE = 0.2

function wilson(wins, matches) {
  const p = wins / matches
  const z = RANKING_Z

  return (p + (z * z) / (2 * matches) - z * Math.sqrt((p * (1 - p)) / matches + (z * z) / (4 * matches * matches))) / (1 + (z * z) / matches)
}

function rankingRows(entries, total) {
  return [...entries.values()]
    .map(o => {
      const matches = o.wins + o.losses
      const presence = o.tournaments.size / total

      return { ...o, matches, tournaments: o.tournaments.size, years: o.years.size, last: o.last.size, ratio: o.wins / matches, consistency: (1 - RANKING_PRESENCE) * wilson(o.wins, matches) + RANKING_PRESENCE * presence }
    })
    .sort((a, b) => b.consistency - a.consistency || b.tournaments - a.tournaments)
}

function buildRankings(events) {
  const registry = readRegistry()
  const canonical = byOfficialName(registry)
  const hidden = new Set(registry.filter(p => p.hidden).map(p => p.name))
  const results = []
  const totals = new Map()
  const appearances = []
  const playedTotals = new Map()

  for (const post of events) {
    const year = post.date.getUTCFullYear()

    for (const tournament of post.data.tournaments ?? []) {
      const key = `${post.url}${tournament.type}`
      let counted = false
      let listed = false

      for (const division of tournament.divisions) {
        for (const entry of division.players) {
          const info = canonical.get(entry.name)
          const name = info?.name ?? entry.name

          if (hidden.has(name)) continue

          listed = true
          appearances.push({ year, key, name })

          const record = /^(\d+)-(\d+)-(\d+)$/.exec(entry.record ?? "")

          if (!record) continue

          counted = true
          results.push({ year, key, name, display: info?.nickname ?? name, slug: slugify(info?.nickname ?? name), wins: Number(record[1]), losses: Number(record[2]) })
        }
      }

      if (counted) totals.set(year, (totals.get(year) ?? 0) + 1)
      if (listed) playedTotals.set(year, (playedTotals.get(year) ?? 0) + 1)
    }
  }

  const lastYear = Math.max(...totals.keys())
  const collect = (filter, total) => {
    const entries = new Map()

    for (const r of results.filter(filter)) {
      if (!entries.has(r.name)) entries.set(r.name, { name: r.name, display: r.display, slug: r.slug, wins: 0, losses: 0, tournaments: new Set(), years: new Set(), last: new Set() })

      const e = entries.get(r.name)
      e.wins += r.wins
      e.losses += r.losses
      e.tournaments.add(r.key)
      e.years.add(r.year)

      if (r.year === lastYear) e.last.add(r.key)
    }

    const played = new Map()

    for (const a of appearances.filter(filter)) {
      if (!played.has(a.name)) played.set(a.name, new Set())
      played.get(a.name).add(a.key)
    }

    return rankingRows(entries, total).map(o => ({ ...o, played: played.get(o.name).size }))
  }
  const sum = counts => [...counts.values()].reduce((a, b) => a + b, 0)
  const total = sum(totals)
  const general = collect(() => true, total).filter(o => o.last >= RANKING_MIN && (o.tournaments >= RANKING_MIN * o.years || o.consistency > 0.5))
  const years = [...totals.keys()].sort((a, b) => b - a).map(year => ({ year, total: playedTotals.get(year), players: collect(r => r.year === year, totals.get(year)).filter(o => o.tournaments >= RANKING_MIN) }))

  general.forEach((o, i) => (o.place = i + 1))

  return { lastYear, general: { total: sum(playedTotals), players: general }, years }
}

function seconds(time) {
  if (!time) return 0
  if (/^\d+$/.test(time)) return Number(time)

  const parts = { h: 3600, m: 60, s: 1 }

  return [...time.matchAll(/(\d+)([hms])/g)].reduce((total, [, n, unit]) => total + Number(n) * parts[unit], 0)
}

function youtubeEmbed(link) {
  const url = new URL(link)
  const id = url.hostname === "youtu.be" ? url.pathname.slice(1) : url.searchParams.get("v")
  const start = seconds(url.searchParams.get("t") ?? url.searchParams.get("start"))

  return `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ""}`
}

function placed(tournament, place) {
  return tournament.divisions[0].players.find(p => p.place === place)
}

function champions(post) {
  const tournaments = post.data.tournaments ?? []

  return tournaments.map(t => ({ tournament: t, player: placed(t, 1), runnerUp: placed(t, 2) })).filter(c => c.player)
}

export default function (config) {
  config.addPassthroughCopy("src/assets")
  config.addPassthroughCopy("src/photos")
  config.addPassthroughCopy("src/standings")
  config.addWatchTarget("src/assets")
  config.addWatchTarget("src/_data/players.json")

  let photos = readPhotos()
  let registry = byOfficialName(readRegistry())

  config.on("eleventy.before", () => {
    photos = readPhotos()
    registry = byOfficialName(readRegistry())
  })

  config.addCollection("eventsDesc", api => api.getFilteredByTag("events").sort((a, b) => b.date - a.date))
  config.addCollection("players", api => buildPlayers(api.getFilteredByTag("events").sort((a, b) => b.date - a.date)))
  config.addCollection("rankings", api => [buildRankings(api.getFilteredByTag("events"))])

  config.addFilter("displayName", name => registry.get(name)?.nickname ?? name)
  config.addFilter("youtubeEmbed", youtubeEmbed)
  config.addFilter("photos", date => photos[key(date)] ?? [])
  config.addFilter("cover", date => (photos[key(date)] ?? [])[0])
  config.addFilter("day", date => new Date(date).getUTCDate())
  config.addFilter("month", date => MONTHS[new Date(date).getUTCMonth()])
  config.addFilter("year", date => new Date(date).getUTCFullYear())
  config.addFilter("iso", date => key(date))
  config.addFilter("longDate", date => {
    const d = new Date(date)

    return `${d.getUTCDate()} de ${LONG_MONTHS[d.getUTCMonth()]} de ${d.getUTCFullYear()}`
  })
  config.addFilter("photoCount", n => (n === 0 ? "sem fotos" : n === 1 ? "1 foto" : `${n} fotos`))
  config.addFilter("playerGroups", (players, today) => {
    const since = new Date(today)
    since.setUTCMonth(since.getUTCMonth() - 6)
    const byName = (a, b) => a.display.localeCompare(b.display, "pt-BR")
    const hallOfFame = youth =>
      players
        .map(p => ({ player: p, wins: p.wins.filter(w => w.youth === youth).length }))
        .filter(c => c.wins)
        .sort((a, b) => b.wins - a.wins || byName(a.player, b.player))
    const rest = players.filter(p => !p.wins.length)

    return {
      champions: hallOfFame(false),
      youthChampions: hallOfFame(true),
      recent: rest.filter(p => p.entries[0].post.date >= since).sort(byName),
      others: rest.filter(p => p.entries[0].post.date < since).sort(byName)
    }
  })
  config.addFilter("playerNamed", (players, name) => players.find(p => p.name === name))
  config.addFilter("percent", n => `${(n * 100).toFixed(1).replace(".", ",")}%`)
  config.addFilter("winCount", n => (n === 1 ? "1 vitória" : `${n} vitórias`))
  config.addFilter("placed", placed)
  config.addFilter("champions", champions)
  config.addFilter("latestChampions", (posts, limit) => posts.flatMap(post => champions(post).map(c => ({ ...c, post }))).slice(0, limit))
  config.addFilter("store", (id, stores) => stores.find(s => s.id === id))
  config.addFilter("byYear", posts => {
    const groups = new Map()

    for (const post of posts) {
      const year = post.date.getUTCFullYear()

      if (!groups.has(year)) groups.set(year, [])
      groups.get(year).push(post)
    }

    return [...groups.entries()].map(([year, items]) => ({ year, items }))
  })
  config.addFilter("eventOn", (posts, date) => posts.find(p => key(p.date) === key(date)))
  config.addFilter("countTypes", posts => posts.reduce((c, p) => {
    for (const t of p.data.types ?? []) c[t] = (c[t] ?? 0) + 1

    return c
  }, {}))
  config.addFilter("withAnyType", (posts, types) => posts.filter(p => (p.data.types ?? []).some(t => types.includes(t))))
  config.addFilter("fromStore", (posts, id) => posts.filter(p => p.data.store === id))
  config.addFilter("withResults", posts => posts.filter(p => (p.data.tournaments ?? []).length))
  config.addFilter("totalPhotos", posts => posts.reduce((n, p) => n + (photos[key(p.date)] ?? []).length, 0))
  config.addFilter("uniquePlayers", posts => {
    const names = new Set()

    for (const p of posts) for (const t of p.data.tournaments ?? []) for (const d of t.divisions) for (const pl of d.players) names.add(registry.get(pl.name)?.name ?? pl.name)

    return names.size
  })
  config.addFilter("upcoming", (events, today) => events.filter(e => (e.end ?? e.date) >= today).sort((a, b) => a.date.localeCompare(b.date)))
  config.addFilter("neighbors", (posts, url) => {
    const i = posts.findIndex(p => p.url === url)

    return { previous: posts[i + 1], next: posts[i - 1] }
  })
  config.addGlobalData("today", () => new Date().toISOString().slice(0, 10))

  return {
    dir: { input: "src", includes: "_includes", data: "_data", output: "_site" },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk"
  }
}
