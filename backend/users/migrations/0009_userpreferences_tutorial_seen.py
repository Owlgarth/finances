from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ('users', '0008_userpreferences_density_userpreferences_start_page_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='userpreferences',
            name='tutorial_seen',
            field=models.BooleanField(
                default=False,
                help_text='The guided tour was finished or skipped once, so it no longer opens by itself',
            ),
        ),
    ]
