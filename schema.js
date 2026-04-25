const schema = {
  type: "object",
  required: ["category"],
  properties: {
    version: { type: "string" },
    category: { type: "string" },
    levels: {
      type: "object",
      properties: {
        Foundation: { type: "array", items: { $ref: "#/definitions/topic" } },
        Mechanism: { type: "array", items: { $ref: "#/definitions/topic" } },
        Regulation: { type: "array", items: { $ref: "#/definitions/topic" } },
        Clinical: { type: "array", items: { $ref: "#/definitions/topic" } }
      }
    },
    topics: {
      type: "array",
      items: { $ref: "#/definitions/topic" }
    }
  },
  definitions: {
    topic: {
      type: "object",
      required: ["id", "summary"],
      anyOf: [
        { required: ["title"] },
        { required: ["topic"] }
      ],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        topic: { type: "string" },
        summary: { type: "string" },
        level: { type: "string" },
        category: { type: "string" },
        keywords: { type: "array", items: { type: "string" } },
        synonyms: { type: "array", items: { type: "string" } },
        details: { type: "string" },
        definition: { type: "string" },
        core_concept: { type: "string" },
        mechanism: { type: "string" },
        clinical_relevance: { type: "string" },
        summary_content: { type: "string" },
        images: { type: "array", items: { type: "string" } },
        videos: { type: "array", items: { type: "string" } },
        articles: { type: "array", items: { type: "string" } },
        books: { type: "array", items: { type: "string" } }
      }
    }
  }
};

module.exports = schema;
