import os

from dotenv import load_dotenv
from openai import OpenAI


def main() -> None:
    load_dotenv()
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError(
            "OPENAI_API_KEY is missing from the environment or .env file."
        )

    client = OpenAI(api_key=api_key)

    chat_response = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": "Respond with exactly: OK"}],
        max_tokens=10,
    )
    print("CHAT_OK:", chat_response.choices[0].message.content.strip())
    print("CHAT_USAGE:", chat_response.usage)

    embedding_response = client.embeddings.create(
        model="text-embedding-3-small",
        input=["provider health check"],
    )
    print("EMBEDDING_OK:", len(embedding_response.data[0].embedding))
    print("EMBEDDING_USAGE:", embedding_response.usage)


if __name__ == "__main__":
    main()
