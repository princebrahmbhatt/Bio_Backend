const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const rateLimit = require('express-rate-limit');
const chokidar = require('chokidar');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const curriculumSchema = require('./schema');

const app = express();
app.use(cors());
app.use(express.json());

// AJV Initialization
const ajv = new Ajv({ allErrors: true, useDefaults: true });
addFormats(ajv);
const validate = ajv.compile(curriculumSchema);

// Content Loading & Double-Fallback
let categories = [];
let topics = [];
let invertedIndex = {}; // token -> [topicIds]

const dataDir = path.join(__dirname, 'data');
const curriculumDir = path.join(dataDir, 'curriculum');
const logsDir = path.join(__dirname, 'logs');
const analyticsFile = path.join(logsDir, 'analytics.log');

// Ensure log dir exists
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
}

function logError(message, filename = '') {
    const timestamp = new Date().toISOString();
    const prefix = filename ? `[ERROR] Failed to load ${filename} → ` : '[ERROR] ';
    console.error(`${timestamp} ${prefix}${message}`);
}

function loadData() {
    const timestamp = new Date().toISOString();
    console.log(`\n[${timestamp}] --- Starting Atomic Curriculum Reload ---`);
    
    let nextCategories = [];
    let nextTopics = [];
    let nextInvertedIndex = {};

    // 1. Safe Category Loading
    try {
        const catPath = path.join(dataDir, 'categories.json');
        if (fs.existsSync(catPath)) {
            nextCategories = JSON.parse(fs.readFileSync(catPath, 'utf8'));
        } else {
            logError('categories.json missing. Using empty array.');
        }
    } catch (err) {
        logError(`categories.json parse error: ${err.message}`);
        // If we already have categories, keep them as fallback for this specific load
        nextCategories = categories.length > 0 ? categories : [];
    }

    const processTopic = (t, category, level = 'Foundation') => {
        try {
            t.title = t.title || t.topic;
            t.category = category;
            t.level = t.level || level;
            t.keywords = t.keywords || [];
            t.synonyms = t.synonyms || [];
            t.images = t.images || [];
            t.videos = t.videos || [];
            
            nextTopics.push(t);
        } catch (err) {
            logError(`Topic processing failed: ${err.message}`);
        }
    };

    // 2. Safe Curriculum Loading
    if (fs.existsSync(curriculumDir)) {
        try {
            const files = fs.readdirSync(curriculumDir);
            files.forEach(file => {
                if (!file.endsWith('.json')) return;

                const filePath = path.join(curriculumDir, file);
                try {
                    const raw = fs.readFileSync(filePath, 'utf8');
                    const data = JSON.parse(raw);
                    
                    const valid = validate(data);
                    if (!valid) {
                        const errMsgs = validate.errors.map(e => `${e.instancePath} ${e.message}`).join(', ');
                        logError(errMsgs, file);
                        return; // Skip invalid file
                    }
                    
                    if (data.levels) {
                        Object.keys(data.levels).forEach(level => {
                            const levelTopics = data.levels[level];
                            if (Array.isArray(levelTopics)) {
                                levelTopics.forEach(t => processTopic(t, data.category, level));
                            }
                        });
                    }

                    if (data.topics && Array.isArray(data.topics)) {
                        data.topics.forEach(t => processTopic(t, data.category, t.level));
                    }
                } catch (err) {
                    logError(`Syntax Error: ${err.message}`, file);
                }
            });
        } catch (err) {
            logError(`Catastrophic curriculum directory error: ${err.message}`);
        }
    }

    // 3. Prevent total data wipe if all new loads failed and we had data before
    if (nextTopics.length === 0 && topics.length > 0) {
        logError('RELOAD ABORTED: No valid topics found in new scan. Retaining existing data to prevent outage.');
        return false;
    }

    // 4. Atomic Swap
    categories = nextCategories;
    topics = nextTopics;
    
    // 5. Rebuild Search Index Atomically
    try {
        nextInvertedIndex = {};
        topics.forEach(t => {
            const indexText = [
                t.title,
                ...(t.keywords || []),
                ...(t.synonyms || []),
                t.summary,
                t.definition,
                t.core_concept,
                t.mechanism,
                t.clinical_relevance,
                t.details
            ].filter(Boolean).join(' ');

            const tokens = tokenize(indexText);
            tokens.forEach(token => {
                if (!nextInvertedIndex[token]) nextInvertedIndex[token] = new Set();
                nextInvertedIndex[token].add(t.id);
            });
        });
        invertedIndex = nextInvertedIndex;
        console.log(`[${new Date().toISOString()}] Index built: ${Object.keys(invertedIndex).length} tokens over ${topics.length} topics`);
    } catch (err) {
        logError(`Index build failed: ${err.message}. Search may be unstable.`);
    }

    console.log(`[${new Date().toISOString()}] --- Reload Complete ---`);
    return true;
}

function watchCurriculumChanges() {
    try {
        const watcher = chokidar.watch(curriculumDir, {
            persistent: true,
            ignoreInitial: true,
            awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 } // Ensure file is fully written
        });

        watcher
            .on('all', (event, path) => {
                console.log(`[${new Date().toISOString()}] Watcher Detected: ${event} on ${path}`);
                const success = loadData();
                if (success) {
                    console.log(`[${new Date().toISOString()}] Hot-Reload Successful`);
                } else {
                    console.warn(`[${new Date().toISOString()}] Hot-Reload FAILED (Kept existing data)`);
                }
            })
            .on('error', error => logError(`Watcher Error: ${error.message}`));

        console.log(`Watching for changes in: ${curriculumDir}`);
    } catch (err) {
        logError(`Failed to initialize watcher: ${err.message}`);
    }
}

function tokenize(text) {
    if (!text) return [];
    try {
        return text.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(t => t.length > 2);
    } catch (err) {
        return [];
    }
}

// Initial Load
loadData();
watchCurriculumChanges();

// Middlewares
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 200, message: { error: 'Too many requests' } });
app.use(limiter);

// Endpoints
app.get('/api/categories', (req, res) => {
    try {
        res.json(categories);
    } catch (err) {
        res.status(500).json({ error: "Failed to retrieve categories" });
    }
});

app.get('/api/topics', (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const categoryFilter = req.query.category;
        
        let result = topics;
        if (categoryFilter) {
            result = result.filter(t => t.category === categoryFilter);
            res.json({
                total: result.length,
                page: 1,
                limit: result.length,
                data: result.map(t => ({ id: t.id, topic: t.title, summary: t.summary, category: t.category, keywords: t.keywords || [], level: t.level }))
            });
            return;
        }
        
        const start = (page - 1) * limit;
        res.json({
            total: result.length,
            page,
            limit,
            data: result.slice(start, start + limit).map(t => ({ id: t.id, topic: t.title, summary: t.summary, category: t.category, keywords: t.keywords || [], level: t.level }))
        });
    } catch (err) {
        res.status(500).json({ error: "Something went wrong" });
    }
});

app.get('/api/topics/:id', (req, res) => {
    try {
        const topic = topics.find(t => t.id === req.params.id);
        if (!topic) return res.status(404).json({ error: 'Topic not found' });
        
        logAnalytics('topic_view', { id: topic.id });
        
        // Dynamic Related Topics
        let relatedScores = [];
        topics.forEach(other => {
            if (other.id === topic.id) return;
            let score = 0;
            if (other.category === topic.category) score += 3;
            
            let sharedKeys = (topic.keywords || []).filter(k => (other.keywords || []).includes(k)).length;
            score += sharedKeys * 2;
            
            let sharedSyns = (topic.synonyms || []).filter(s => (other.synonyms || []).includes(s)).length;
            score += sharedSyns * 2;
            
            if (score > 0) relatedScores.push({ id: other.id, title: other.title, score });
        });
        
        relatedScores.sort((a,b) => b.score - a.score);
        const related = relatedScores.slice(0, 5).map(r => ({ id: r.id, topic: r.title }));
        
        res.json({ ...topic, related });
    } catch (err) {
        res.status(500).json({ error: "Something went wrong" });
    }
});

app.get('/api/search', (req, res) => {
    try {
        const q = req.query.q;
        if (!q) return res.json([]);
        
        logAnalytics('search_query', { query: q });
        
        const queryTokens = tokenize(q);
        const scores = {}; // id -> score
        
        queryTokens.forEach(token => {
            Object.keys(invertedIndex).forEach(idxToken => {
                if (idxToken.includes(token)) {
                    let matchTypeScore = (idxToken === token) ? 2 : 1; 
                    Array.from(invertedIndex[idxToken]).forEach(id => {
                        const t = topics.find(t => t.id === id);
                        if (!t) return;
                        
                        let tokenScore = 0;
                        if (tokenize(t.title).includes(token)) tokenScore += 5;
                        else if ((t.keywords || []).some(k => tokenize(k).includes(token))) tokenScore += 3;
                        else if ((t.synonyms || []).some(s => tokenize(s).includes(token))) tokenScore += 3;
                        else tokenScore += 1;
                        
                        if (!scores[id]) scores[id] = 0;
                        scores[id] += tokenScore * matchTypeScore;
                    });
                }
            });
        });
        
        const result = Object.keys(scores)
            .sort((a, b) => scores[b] - scores[a])
            .slice(0, 20)
            .map(id => topics.find(t => t.id === id))
            .map(t => ({ id: t.id, topic: t.title, category: t.category, summary: t.summary }));
            
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: "Something went wrong" });
    }
});

// Global Error Handler
app.use((err, req, res, next) => {
    logError(`Uncaught Runtime Error: ${err.message}\nStack: ${err.stack}`);
    res.status(500).json({ error: 'Something went wrong' });
});

app.listen(5000, () => {
    console.log(`[${new Date().toISOString()}] BioAcademy Backend listening on port 5000`);
});


