/// <reference types="node" />
import type { LocaleStateInput } from '@yumeshelf/i18n';
import { describe, expect, it } from 'vitest';
import { resolvePostUpdateNotificationCopy } from './post-update';

const FULL_LANGUAGE_STATE: LocaleStateInput = {
  builtIn: [
    {
      code: 'en',
      strings: {
        post_update_notification_title: 'YumeShelf Updated to v{version}',
        post_update_os_notification_body: 'Update complete. Click to open YumeShelf.',
      },
    },
    {
      code: 'ja',
      aliases: ['japanese'],
      strings: {
        post_update_notification_title: 'ユメシェルフは v{version} に更新されました',
        post_update_os_notification_body: 'アップデートが完了しました。クリックして YumeShelf を開きます。',
      },
    },
    {
      code: 'zh',
      strings: {
        post_update_notification_title: '梦之架已更新到 v{version}',
        post_update_os_notification_body: '更新已完成。点击打开 YumeShelf。',
      },
    },
  ],
  installed: [
    {
      code: 'vi',
      strings: {
        post_update_notification_title: 'YumeShelf đã được cập nhật lên v{version}',
        post_update_os_notification_body: 'Cập nhật hoàn tất. Nhấn để mở YumeShelf.',
      },
    },
  ],
};

describe('resolvePostUpdateNotificationCopy', () => {
  it('resolves localized title and body across en, ja, zh, and vi', () => {
    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: 'en',
      })
    ).toEqual({
      title: 'YumeShelf Updated to v3.7.0',
      body: 'Update complete. Click to open YumeShelf.',
    });

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: 'ja',
      })
    ).toEqual({
      title: 'ユメシェルフは v3.7.0 に更新されました',
      body: 'アップデートが完了しました。クリックして YumeShelf を開きます。',
    });

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: 'zh',
      })
    ).toEqual({
      title: '梦之架已更新到 v3.7.0',
      body: '更新已完成。点击打开 YumeShelf。',
    });

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: 'vi',
      })
    ).toEqual({
      title: 'YumeShelf đã được cập nhật lên v3.7.0',
      body: 'Cập nhật hoàn tất. Nhấn để mở YumeShelf.',
    });
  });

  it('inherits English body per-key when a partial installed pack omits post_update_os_notification_body', () => {
    const partialState: LocaleStateInput = {
      builtIn: [
        {
          code: 'en',
          strings: {
            post_update_notification_title: 'YumeShelf Updated to v{version}',
            post_update_os_notification_body: 'EN Body from state.',
          },
        },
      ],
      installed: [
        {
          code: 'fr',
          strings: {
            post_update_notification_title: 'YumeShelf mis à jour en v{version}',
          },
        },
      ],
    };

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: partialState,
        version: '3.7.0',
        preferredLanguage: 'fr',
      })
    ).toEqual({
      title: 'YumeShelf mis à jour en v3.7.0',
      body: 'EN Body from state.',
    });
  });

  it('falls back from omitted or blank preferredLanguage to osLocale, and prefers explicit preferredLanguage over osLocale', () => {
    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        osLocale: 'ja-JP',
      })
    ).toEqual({
      title: 'ユメシェルフは v3.7.0 に更新されました',
      body: 'アップデートが完了しました。クリックして YumeShelf を開きます。',
    });

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: '   ',
        osLocale: 'ja-JP',
      })
    ).toEqual({
      title: 'ユメシェルフは v3.7.0 に更新されました',
      body: 'アップデートが完了しました。クリックして YumeShelf を開きます。',
    });

    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0',
        preferredLanguage: 'zh',
        osLocale: 'ja-JP',
      })
    ).toEqual({
      title: '梦之架已更新到 v3.7.0',
      body: '更新已完成。点击打开 YumeShelf。',
    });
  });

  it('interpolates version replacement metacharacters ($&, $$) literally without corruption', () => {
    expect(
      resolvePostUpdateNotificationCopy({
        languageState: FULL_LANGUAGE_STATE,
        version: '3.7.0-$&-$$',
        preferredLanguage: 'en',
      })
    ).toEqual({
      title: 'YumeShelf Updated to v3.7.0-$&-$$',
      body: 'Update complete. Click to open YumeShelf.',
    });
  });

  it('falls back to hardcoded English defaults when languageState is null or values are blank', () => {
    expect(
      resolvePostUpdateNotificationCopy({
        languageState: null,
        version: '3.7.0',
        preferredLanguage: 'ja',
      })
    ).toEqual({
      title: 'YumeShelf Updated to v3.7.0',
      body: 'Update complete. Click to open YumeShelf.',
    });

    const blankState: LocaleStateInput = {
      locales: {
        en: {
          post_update_notification_title: '   ',
          post_update_os_notification_body: 123,
        },
      },
    };
    expect(
      resolvePostUpdateNotificationCopy({
        languageState: blankState,
        version: '3.7.0',
      })
    ).toEqual({
      title: 'YumeShelf Updated to v3.7.0',
      body: 'Update complete. Click to open YumeShelf.',
    });
  });
});
