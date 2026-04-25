const fs = require('fs').promises;
const path = require('path');
const yts = require('yt-search');
const axios = require('axios');

const curriculumDir = path.join(__dirname, 'data', 'curriculum');
const topicsFile = path.join(__dirname, 'data', 'topics.json');
const AGENT_HEADER = { 'User-Agent': 'BioAcademyContentGenerator/v3.0 (medical-grade-automation)' };

const textbookMap = {
    "anatomy": ["Gray's Anatomy", "Netter's Atlas of Human Anatomy"],
    "physiology": ["Guyton & Hall Textbook of Medical Physiology", "Costanzo Physiology"],
    "pathology": ["Robbins Basic Pathology", "Goljan Rapid Review Pathology"],
    "biochemistry": ["Harper's Illustrated Biochemistry", "Lehninger Principles of Biochemistry"],
    "pharmacology": ["Katzung Basic & Clinical Pharmacology", "Rang & Dale's Pharmacology"],
    "genetics": ["Thompson & Thompson Genetics in Medicine", "Campbell Biology"],
    "microbiology": ["Jawetz Melnick & Adelbergs Medical Microbiology"],
    "immunology": ["Abbas Basic Immunology"],
    "molecular": ["Molecular Biology of the Cell (Alberts)", "Campbell Biology"],
    "cell": ["Molecular Biology of the Cell (Alberts)", "Campbell Biology"]
};

function getBooks(category) {
    const normalized = category.toLowerCase().replace(/[^a-z]/g, '');
    for (const key in textbookMap) {
        if (normalized.includes(key) || key.includes(normalized)) return textbookMap[key];
    }
    return ["Campbell Biology", "Guyton & Hall"];
}

const usedVideoIds = new Set();
const delay = (ms) => new Promise(res => setTimeout(res, ms));

function cleanName(name) {
    if (!name) return "";
    let cleaned = name.replace(/^(Mechanism of|Regulation of|Clinical Applications:|Regulation via|The|Organization of|Anatomy of|Mechanism of Ventilation:|Clinical Principles of|Clinical Practice:|Regulation by|Hormone Classes:|The Master Control:)\s+/i, '');
    cleaned = cleaned.split(':')[0].trim();
    return cleaned;
}

async function fetchWikiImage(originalName) {
    const cleaned = cleanName(originalName);
    try {
        const searchRes = await axios.get('https://en.wikipedia.org/w/api.php', {
            headers: AGENT_HEADER,
            params: { action: 'query', list: 'search', srsearch: cleaned + " diagram", format: 'json', srlimit: 1 }
        });
        let title = cleaned;
        if (searchRes.data.query.search.length > 0) title = searchRes.data.query.search[0].title;

        const imgRes = await axios.get('https://en.wikipedia.org/w/api.php', {
            headers: AGENT_HEADER,
            params: { action: 'query', titles: title, prop: 'pageimages', format: 'json', pithumbsize: 1200 }
        });
        const pages = imgRes.data.query.pages;
        const pageId = Object.keys(pages)[0];
        if (pageId !== '-1' && pages[pageId].thumbnail) return pages[pageId].thumbnail.source;
        return null;
    } catch { return null; }
}

async function fetchYouTubeVideo(topicName) {
    try {
        const cleaned = cleanName(topicName);
        const query = `${cleaned} (Osmosis OR "Ninja Nerd" OR "Khan Academy" OR "Armando Hasudungan")`;
        const r = await yts(query);
        const videos = (r.videos || []).filter(v => v.seconds < 2400); // Avoid extremely long videos
        for (const v of videos) {
            if (!usedVideoIds.has(v.videoId)) {
                usedVideoIds.add(v.videoId);
                return `https://www.youtube.com/embed/${v.videoId}`;
            }
        }
        return null;
    } catch { return null; }
}

async function fetchArticles(topicName) {
    const cleaned = cleanName(topicName);
    try {
        const res = await axios.get('https://www.ebi.ac.uk/europepmc/webservices/rest/search', {
            params: { query: `${cleaned} AND (REVIEW OR JOURNAL) HAS_PDF:y`, format: 'json', resultType: 'lite', pageSize: 1 }
        });
        const result = res.data.resultList.result || [];
        if (result.length > 0) {
            if (result[0].pmid) return [`https://pubmed.ncbi.nlm.nih.gov/${result[0].pmid}/`];
            if (result[0].pmcid) return [`https://www.ncbi.nlm.nih.gov/pmc/articles/${result[0].pmcid}/`];
        }
        return [`https://en.wikipedia.org/wiki/${encodeURIComponent(cleaned.replace(/ /g, '_'))}`];
    } catch { return [`https://en.wikipedia.org/wiki/${encodeURIComponent(cleaned.replace(/ /g, '_'))}`]; }
}

async function processTopic(topic, category) {
    const title = topic.title || topic.topic;
    console.log(`      -> Processing: ${title}`);
    
    // Only enrich if empty or specifically needed
    const [img, vid, art] = await Promise.all([
        topic.images?.length ? Promise.resolve(topic.images[0]) : fetchWikiImage(title),
        topic.videos?.length ? Promise.resolve(topic.videos[0]) : fetchYouTubeVideo(title),
        topic.articles?.length ? Promise.resolve(topic.articles) : fetchArticles(title)
    ]);

    return {
        ...topic,
        images: img ? [img] : [],
        videos: vid ? [vid] : [],
        articles: Array.isArray(art) ? art : (art ? [art] : []),
        books: topic.books?.length ? topic.books : getBooks(category),
        category: category // Ensure category tag is there for master search
    };
}

async function run() {
    const files = (await fs.readdir(curriculumDir)).filter(f => f.endsWith('.json'));
    const allTopics = [];

    for (const file of files) {
        const filePath = path.join(curriculumDir, file);
        const raw = await fs.readFile(filePath, 'utf8');
        const data = JSON.parse(raw);
        const category = data.category || file.replace('.json', '');
        console.log(`\nCATEGORY: ${category} [File: ${file}]`);

        if (data.levels) {
            // Version 2 structure (nested levels)
            for (const levelName in data.levels) {
                console.log(`   Level: ${levelName}`);
                const enrichedLevel = [];
                for (const topic of data.levels[levelName]) {
                    const enriched = await processTopic(topic, category);
                    enrichedLevel.push(enriched);
                    allTopics.push(enriched);
                    await delay(100);
                }
                data.levels[levelName] = enrichedLevel;
            }
        } else if (data.topics) {
            // Version 1 structure (flat array)
            const enrichedTopics = [];
            for (const topic of data.topics) {
                const enriched = await processTopic(topic, category);
                enrichedTopics.push(enriched);
                allTopics.push(enriched);
                await delay(100);
            }
            data.topics = enrichedTopics;
        }

        // Save individual file back
        await fs.writeFile(filePath, JSON.stringify(data, null, 2));
        console.log(`✅ Saved individual file: ${file}`);
    }

    // Update master topics.json
    const masterOutput = {
        version: "4.0",
        generated_at: new Date().toISOString(),
        total_count: allTopics.length,
        topics: allTopics
    };
    await fs.writeFile(topicsFile, JSON.stringify(masterOutput, null, 2));
    
    console.log(`\n🚀 ALL DONE!`);
    console.log(`Master topics.json updated with ${allTopics.length} entries.`);
}

run().catch(console.error);
